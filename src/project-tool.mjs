import { runProjectTool } from "./project-artifact.mjs";
import { serializeProjectToolResult } from "./project-evidence.mjs";

function execute(kind, request) {
  const result = runProjectTool(kind, request, { includePreflightEvidence: request?.includePreflightEvidence === true });
  return serializeProjectToolResult(result);
}

// A single Rust reservation owns the pipe. Keep the original report as a separate
// JSON line so its byte budget and serialization are identical to the CLI's.
async function serve() {
  const { createInterface } = await import("node:readline");
  const { once } = await import("node:events");
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const [id, kind, request] = JSON.parse(line);
    let ok = true, output;
    try {
      output = execute(kind, request);
    } catch (error) {
      ok = false;
      output = JSON.stringify(error.message);
    }
    if (!process.stdout.write(JSON.stringify([id, ok]) + "\n" + output + "\n")) await once(process.stdout, "drain");
  }
}

try {
  const [kind, input, ...extra] = process.argv.slice(2);
  if (kind === "--worker" && input === undefined) {
    await serve();
  } else {
    if (extra.length || !input) throw new Error("需要工具名称和一个 JSON 参数");
    process.stdout.write(execute(kind, JSON.parse(input)));
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
