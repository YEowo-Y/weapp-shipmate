//! Reuse the most recent project's isolated Node child between adjacent calls.
//! No project data, parsed rules, permissions or reports are cached here.
use super::*;
use std::io::{BufRead, BufReader, Write};
use std::sync::mpsc;
use std::time::SystemTime;

const IDLE: Duration = Duration::from_secs(5);

type Diagnostics = mpsc::Receiver<crate::error::DesktopResult<Vec<u8>>>;

pub(super) struct Idle {
    worker: Option<(Child, Diagnostics)>,
    project: String,
    script: (PathBuf, SystemTime),
    token: u64,
    // Dropping the last sender wakes the previous exchange's idle timer.
    _wake: mpsc::Sender<()>,
}

impl Drop for Idle {
    fn drop(&mut self) {
        if let Some((mut child, _)) = self.worker.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn read_reply(pipe: impl Read, id: &str) -> Result<String, ToolFailure> {
    let mut reader = BufReader::new(pipe);
    let mut header = Vec::new();
    let invalid = "项目工具响应无效，请重试。";
    reader
        .by_ref()
        .take(65)
        .read_until(b'\n', &mut header)
        .map_err(|_| invalid)?;
    let (reply_id, ok): (String, bool) = serde_json::from_slice(&header).map_err(|_| invalid)?;
    if reply_id != id || !header.ends_with(b"\n") {
        return Err(invalid.into());
    }
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take((OUTPUT_LIMIT + 2) as u64)
        .read_until(b'\n', &mut bytes)
        .map_err(|_| invalid)?;
    if bytes.len() > OUTPUT_LIMIT + 1 {
        return Err("本地工具报告过大，请缩小检查范围。".into());
    }
    if bytes.pop() != Some(b'\n') || !reader.buffer().is_empty() {
        return Err(invalid.into());
    }
    if !ok {
        let detail: String = serde_json::from_slice(&bytes).map_err(|_| invalid)?;
        return report(Some(1), false, vec![], detail.as_bytes())
            .map_err(crate::error::DesktopError::into_tool_rejection)
            .map_err(Into::into);
    }
    report(Some(0), false, bytes, &[]).map_err(Into::into)
}

impl Reservation {
    pub(crate) fn run_project(
        &self,
        mut command: Command,
        project: &str,
        kind: &str,
        input: &serde_json::Value,
        timeout: Duration,
    ) -> Result<String, ToolFailure> {
        let inner = &self.runner.0;
        let token = self.token;
        let _lease = Lease {
            runner: &self.runner,
            token,
        };
        let id = token.to_string();
        let mut request = serde_json::to_vec(&(&id, kind, input)).map_err(|_| "工具输入无效。")?;
        request.push(b'\n');
        let entry = command
            .get_args()
            .next()
            .map(PathBuf::from)
            .ok_or("工具入口缺失。")?;
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .map_err(|_| "工具入口不可用。")?;
        let script = (entry, modified);
        let unavailable = "本地工具状态不可用。";
        let (mut stdin, mut stdout, diagnostics) = {
            // Same lock order as cancellation, shutdown and the one-shot runner.
            let mut guard = inner.active.lock().map_err(|_| unavailable)?;
            let active = guard
                .as_mut()
                .filter(|a| a.token == token && a.id == self.id)
                .ok_or(ToolFailure::Canceled)?;
            if active.cancelled || inner.closed.load(Ordering::Acquire) {
                return Err(ToolFailure::Canceled);
            }
            let cached = inner
                .idle
                .lock()
                .map_err(|_| unavailable)?
                .take()
                .filter(|old| old.project == project && old.script == script)
                .and_then(|mut old| {
                    let (child, _) = old.worker.as_mut()?;
                    if matches!(child.try_wait(), Ok(None)) {
                        old.worker.take()
                    } else {
                        None
                    }
                });
            let (child, diagnostics) = match cached {
                Some((child, diagnostics)) => (active.child.insert(child), diagnostics),
                None => {
                    let child = command
                        .arg("--worker")
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::piped())
                        .spawn()
                        .map_err(|_| "无法启动内置工具，请修复或重新安装应用。")?;
                    let child = active.child.insert(child);
                    // Drain concurrently for the lifetime of the process. A full
                    // stderr pipe must never block the request/response protocol.
                    let pipe = child.stderr.take().ok_or(unavailable)?;
                    let (tx, diagnostics) = mpsc::channel();
                    std::thread::Builder::new()
                        .spawn(move || {
                            let _ = tx.send(drain(pipe, Arc::new(AtomicBool::new(false))));
                        })
                        .map_err(|_| unavailable)?;
                    (child, diagnostics)
                }
            };
            (
                child.stdin.take().ok_or(unavailable)?,
                child.stdout.take().ok_or(unavailable)?,
                diagnostics,
            )
        };
        // Never hold the cancellation lock across blocking pipe I/O. Killing the
        // registered child releases both blocked reads and blocked writes.
        let (tx, rx) = mpsc::channel();
        let weak = Arc::downgrade(inner);
        std::thread::Builder::new()
            .spawn(move || {
                let reply = stdin
                    .write_all(&request)
                    .map_err(|_| ToolFailure::from("项目工具输入失败。"))
                    .and_then(|()| read_reply(&mut stdout, &id));
                let (wake, timer) = mpsc::channel();
                if tx.send((reply, stdin, stdout, wake)).is_err() || timer.recv().is_err() {
                    return;
                }
                if let Err(mpsc::RecvTimeoutError::Timeout) = timer.recv_timeout(IDLE) {
                    if let Some(inner) = weak.upgrade() {
                        if let Ok(mut idle) = inner.idle.lock() {
                            if idle.as_ref().is_some_and(|worker| worker.token == token) {
                                idle.take();
                            }
                        }
                    }
                }
            })
            .map_err(|_| unavailable)?;
        let result = rx.recv_timeout(timeout);
        // An early exit (e.g. missing bundled module) can close stdout before
        // stderr. Bound the wait for a broken worker and keep cancellation live.
        let failure = if matches!(result, Ok((Err(_), ..))) {
            diagnostics.recv_timeout(Duration::from_millis(50)).ok()
        } else {
            None
        };
        // On Windows, EOF on both pipes can precede the process exit signal.
        let start = Instant::now();
        let mut guard = inner.active.lock().map_err(|_| unavailable)?;
        let active = loop {
            let active = guard
                .as_mut()
                .filter(|a| a.token == token)
                .ok_or(ToolFailure::Canceled)?;
            if active.cancelled || inner.closed.load(Ordering::Acquire) {
                return Err(ToolFailure::Canceled);
            }
            let Some(stderr) = &failure else { break active };
            let status = active
                .child
                .as_mut()
                .ok_or(unavailable)?
                .try_wait()
                .map_err(|_| unavailable)?;
            if let Some(status) = status {
                if status.success() {
                    break active;
                }
                return report(
                    status.code(),
                    false,
                    vec![],
                    stderr.as_ref().map_err(|e| e.clone())?,
                )
                .map_err(Into::into);
            }
            if start.elapsed() >= Duration::from_millis(100) {
                break active;
            }
            drop(guard);
            std::thread::sleep(Duration::from_millis(2));
            guard = inner.active.lock().map_err(|_| unavailable)?;
        };
        let (reply, stdin, stdout, wake) = result.map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => ToolFailure::TimedOut,
            mpsc::RecvTimeoutError::Disconnected => unavailable.into(),
        })?;
        let reply = reply?;
        let mut idle = inner.idle.lock().map_err(|_| unavailable)?;
        let mut child = active.child.take().ok_or(unavailable)?;
        child.stdin = Some(stdin);
        child.stdout = Some(stdout);
        // Arm expiration only after the exchange has returned and the idle lock is held.
        let _ = wake.send(());
        *idle = Some(Idle {
            worker: Some((child, diagnostics)),
            project: project.to_owned(),
            script,
            token,
            _wake: wake,
        });
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command() -> Command {
        let mut cmd = Command::new("node");
        cmd.arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../src/project-tool.mjs"
        ));
        cmd
    }
    fn run(runner: &ToolRunner, project: &str) -> Result<u32, ToolFailure> {
        let response = runner.reserve_guard_outcome("run")?.run_project(
            command(),
            project,
            "guide",
            &serde_json::json!({"subject":"personal"}),
            TIMEOUT,
        )?;
        let value: serde_json::Value = serde_json::from_str(&response).unwrap();
        assert_eq!(value["data"]["kind"], "guide");
        Ok(runner
            .0
            .idle
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .worker
            .as_ref()
            .unwrap()
            .0
            .id())
    }

    #[test]
    fn reuse_is_project_scoped_and_shutdown_reaps_the_worker() {
        let runner = ToolRunner::default();
        let first = run(&runner, "first").unwrap();
        assert_eq!(first, run(&runner, "first").unwrap());
        assert_ne!(first, run(&runner, "second").unwrap());
        runner.shutdown();
        assert!(runner.0.idle.lock().unwrap().is_none());
        assert!(runner.reserve_guard("after-shutdown").is_err());
    }

    #[test]
    fn cancelled_and_timed_out_workers_do_not_poison_the_next_request() {
        let runner = ToolRunner::default();
        let reserved = runner.reserve_guard_outcome("early").unwrap();
        runner.cancel("early").unwrap();
        assert!(matches!(
            reserved.run_project(command(), "same", "guide", &serde_json::json!({}), TIMEOUT),
            Err(ToolFailure::Canceled)
        ));
        drop(reserved);
        let result = runner
            .reserve_guard_outcome("timeout")
            .unwrap()
            .run_project(
                command(),
                "same",
                "guide",
                &serde_json::json!({}),
                Duration::ZERO,
            );
        assert!(matches!(result, Err(ToolFailure::TimedOut)));
        assert!(runner.0.idle.lock().unwrap().is_none());
        run(&runner, "same").unwrap();
    }

    #[test]
    fn early_exit_preserves_bounded_local_diagnostics_and_releases_the_slot() {
        let runner = ToolRunner::default();
        let file = std::env::temp_dir().join(format!("shipmate-worker-{}.cjs", std::process::id()));
        std::fs::write(
            &file,
            r#"console.error('Missing module\u202e' + 'x'.repeat(9000)); process.exitCode = 7;"#,
        )
        .unwrap();
        let mut cmd = Command::new("node");
        cmd.arg(&file);
        let result = runner.reserve_guard_outcome("exit").unwrap().run_project(
            cmd,
            "same",
            "guide",
            &serde_json::json!({}),
            TIMEOUT,
        );
        std::fs::remove_file(&file).unwrap();
        let error = result.unwrap_err().to_string();
        assert!(
            error.contains("退出码 7") && error.contains("Missing module"),
            "{error}"
        );
        assert!(!error.contains('\u{202e}') && error.contains("截断"));
        assert!(runner.0.idle.lock().unwrap().is_none());
        run(&runner, "same").unwrap();
    }

    #[test]
    fn idle_expiry_reaps_even_without_a_follow_up_call() {
        let runner = ToolRunner::default();
        run(&runner, "one").unwrap();
        let start = Instant::now();
        while runner.0.idle.lock().unwrap().is_some() {
            assert!(start.elapsed() < IDLE + Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(start.elapsed() >= IDLE - Duration::from_secs(1));
    }

    #[test]
    fn only_valid_worker_rejections_are_item_failures() {
        let rejected =
            read_reply(b"[\"3\",false]\n\"local detail\"\n".as_slice(), "3").unwrap_err();
        assert_eq!(rejected.code(), "tool_rejected");
        assert!(rejected.to_string().contains("local detail"));
        for input in [
            "[\"4\",false]\n\"bad\"\n",
            "[\"3\",false]\n\"bad\"",
            "[\"3\",false]\n{}\n",
            "[\"3\",false]\n\"bad\"\nextra\n",
            "[\"3\",true]\n\n",
        ] {
            let failure = read_reply(input.as_bytes(), "3").unwrap_err();
            assert_eq!(failure.code(), "tool_failed");
        }
    }

    #[test]
    fn response_requires_matching_id_and_complete_bounded_frame() {
        for input in [
            "[\"4\",true]\n{}\n",
            "[\"3\",true]\n{}",
            "not-json\n{}\n",
            "[\"3\",false]\n\"bad\"\n",
        ] {
            assert!(read_reply(input.as_bytes(), "3").is_err());
        }
        assert_eq!(
            read_reply(b"[\"3\",true]\n{}\n".as_slice(), "3").unwrap(),
            "{}"
        );
        let huge = format!("[\"3\",true]\n{}\n", "a".repeat(OUTPUT_LIMIT + 1));
        assert!(read_reply(huge.as_bytes(), "3").is_err());
    }
}
