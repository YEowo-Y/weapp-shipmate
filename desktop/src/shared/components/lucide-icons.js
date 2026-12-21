// @ts-check
// Lucide SVG geometry, pinned upstream; see LUCIDE-LICENSE and LUCIDE-SOURCE.md.
/** @typedef {readonly [tag: keyof SVGElementTagNameMap, attrs: Readonly<Record<string, string>>]} IconNode */

/** @param {string} d @returns {['path', { d: string }]} */
const path = d => ['path', { d }];

// Share the identical outlines used by Lucide status, permission and file icons.
/** @satisfies {IconNode} */
const circleOutline = ["circle", { "cx": "12", "cy": "12", "r": "10" }];
const shieldOutline = path("M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z");
/** @satisfies {IconNode} */
const squareOutline = ["rect", { "width": "18", "height": "18", "x": "3", "y": "3", "rx": "2" }];
const fileOutline = path("M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z");

/** @satisfies {Readonly<Record<string, readonly IconNode[]>>} */
export const iconNodes = {
  "bell": [
    path("M10.268 21a2 2 0 0 0 3.464 0"),
    path("M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326")
  ],
  "plug": [
    path("M12 22v-5"),
    path("M15 8V2"),
    path("M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"),
    path("M9 8V2")
  ],
  "copy": [
    [
      "rect",
      {
        "width": "14",
        "height": "14",
        "x": "8",
        "y": "8",
        "rx": "2",
        "ry": "2"
      }
    ],
    path("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2")
  ],
  "pencil": [
    path("M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"),
    path("m15 5 4 4")
  ],
  "rotate-ccw": [
    path("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"),
    path("M3 3v5h5")
  ],
  "check": [
    path("M20 6 9 17l-5-5")
  ],
  "x": [
    path("M18 6 6 18"),
    path("m6 6 12 12")
  ],
  "loader-circle": [
    path("M21 12a9 9 0 1 1-6.219-8.56")
  ],
  "circle-alert": [
    circleOutline,
    [
      "line",
      {
        "x1": "12",
        "x2": "12",
        "y1": "8",
        "y2": "12"
      }
    ],
    [
      "line",
      {
        "x1": "12",
        "x2": "12.01",
        "y1": "16",
        "y2": "16"
      }
    ]
  ],
  "globe": [
    circleOutline,
    path("M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"),
    path("M2 12h20")
  ],
  "file-text": [
    fileOutline,
    path("M14 2v5a1 1 0 0 0 1 1h5"),
    path("M10 9H8"),
    path("M16 13H8"),
    path("M16 17H8")
  ],
  "terminal": [
    path("M12 19h8"),
    path("m4 17 6-6-6-6")
  ],
  "arrow-up": [
    path("m5 12 7-7 7 7"),
    path("M12 19V5")
  ],
  "square": [
    squareOutline
  ],
  "plus": [
    path("M5 12h14"),
    path("M12 5v14")
  ],
  "chevron-down": [
    path("m6 9 6 6 6-6")
  ],
  "shield-alert": [
    shieldOutline,
    path("M12 8v4"),
    path("M12 16h.01")
  ],
  "arrow-down": [
    path("M12 5v14"),
    path("m19 12-7 7-7-7")
  ],
  "at-sign": [
    [
      "circle",
      {
        "cx": "12",
        "cy": "12",
        "r": "4"
      }
    ],
    path("M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8")
  ],
  "command": [
    path("M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3")
  ],
  "shield-check": [
    shieldOutline,
    path("m9 12 2 2 4-4")
  ],
  "sliders-horizontal": [
    path("M10 5H3"),
    path("M12 19H3"),
    path("M14 3v4"),
    path("M16 17v4"),
    path("M21 12h-9"),
    path("M21 19h-5"),
    path("M21 5h-7"),
    path("M8 10v4"),
    path("M8 12H3")
  ],
  "search": [
    path("m21 21-4.34-4.34"),
    [
      "circle",
      {
        "cx": "11",
        "cy": "11",
        "r": "8"
      }
    ]
  ],
  "folder": [
    path("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z")
  ],
  "share-2": [
    [
      "circle",
      {
        "cx": "18",
        "cy": "5",
        "r": "3"
      }
    ],
    [
      "circle",
      {
        "cx": "6",
        "cy": "12",
        "r": "3"
      }
    ],
    [
      "circle",
      {
        "cx": "18",
        "cy": "19",
        "r": "3"
      }
    ],
    [
      "line",
      {
        "x1": "8.59",
        "x2": "15.42",
        "y1": "13.51",
        "y2": "17.49"
      }
    ],
    [
      "line",
      {
        "x1": "15.41",
        "x2": "8.59",
        "y1": "6.51",
        "y2": "10.49"
      }
    ]
  ],
  "ellipsis": [
    [
      "circle",
      {
        "cx": "12",
        "cy": "12",
        "r": "1"
      }
    ],
    [
      "circle",
      {
        "cx": "19",
        "cy": "12",
        "r": "1"
      }
    ],
    [
      "circle",
      {
        "cx": "5",
        "cy": "12",
        "r": "1"
      }
    ]
  ],
  "chevron-right": [
    path("m9 18 6-6-6-6")
  ],
  "list-checks": [
    path("M13 5h8"),
    path("M13 12h8"),
    path("M13 19h8"),
    path("m3 17 2 2 4-4"),
    path("m3 7 2 2 4-4")
  ],
  "clock": [
    circleOutline,
    path("M12 6v6l4 2")
  ],
  "user": [
    path("M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"),
    [
      "circle",
      {
        "cx": "12",
        "cy": "7",
        "r": "4"
      }
    ]
  ],
  "bot": [
    path("M12 8V4H8"),
    [
      "rect",
      {
        "width": "16",
        "height": "12",
        "x": "4",
        "y": "8",
        "rx": "2"
      }
    ],
    path("M2 14h2"),
    path("M20 14h2"),
    path("M15 13v2"),
    path("M9 13v2")
  ],
  "arrow-right": [
    path("M5 12h14"),
    path("m12 5 7 7-7 7")
  ],
  "circle": [
    circleOutline
  ],
  "package": [
    path("M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"),
    path("M12 22V12"),
    [
      "polyline",
      {
        "points": "3.29 7 12 12 20.71 7"
      }
    ],
    path("m7.5 4.27 9 5.15")
  ],
  "activity": [
    path("M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2")
  ],
  "arrow-left": [
    path("m12 19-7-7 7-7"),
    path("M19 12H5")
  ],
  "ban": [
    circleOutline,
    path("M4.929 4.929 19.07 19.071")
  ],
  "book-open": [
    path("M12 5v16"),
    path("M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z")
  ],
  "circle-check": [
    circleOutline,
    path("m16 9-5.5 5.5L8 12")
  ],
  "circle-question-mark": [
    circleOutline,
    path("M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"),
    path("M12 17h.01")
  ],
  "circle-x": [
    circleOutline,
    path("m15 9-6 6"),
    path("m9 9 6 6")
  ],
  "external-link": [
    path("M15 3h6v6"),
    path("M10 14 21 3"),
    path("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6")
  ],
  "house": [
    path("M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"),
    path("M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z")
  ],
  "image": [
    [
      "rect",
      {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2",
        "ry": "2"
      }
    ],
    [
      "circle",
      {
        "cx": "9",
        "cy": "9",
        "r": "2"
      }
    ],
    path("m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21")
  ],
  "info": [
    circleOutline,
    path("M12 16v-4"),
    path("M12 8h.01")
  ],
  "message-square": [
    path("M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z")
  ],
  "shield": [
    shieldOutline
  ],
  "trash": [
    path("M10 11v6"),
    path("M14 11v6"),
    path("M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"),
    path("M3 6h18"),
    path("M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2")
  ],
  "triangle-alert": [
    path("m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"),
    path("M12 9v4"),
    path("M12 17h.01")
  ],
  "wallet": [
    path("M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"),
    path("M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4")
  ],
  "archive": [
    ["rect", { "width": "20", "height": "5", "x": "2", "y": "3", "rx": "1" }],
    path("M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"),
    path("M10 12h4")
  ],
  "camera": [
    path("M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"),
    ["circle", { "cx": "12", "cy": "13", "r": "3" }]
  ],
  "chevron-up": [
    path("m18 15-6-6-6 6")
  ],
  "circle-dashed": [
    path("M10.1 2.182a10 10 0 0 1 3.8 0"),
    path("M13.9 21.818a10 10 0 0 1-3.8 0"),
    path("M17.609 3.721a10 10 0 0 1 2.69 2.7"),
    path("M2.182 13.9a10 10 0 0 1 0-3.8"),
    path("M20.279 17.609a10 10 0 0 1-2.7 2.69"),
    path("M21.818 10.1a10 10 0 0 1 0 3.8"),
    path("M3.721 6.391a10 10 0 0 1 2.7-2.69"),
    path("M6.391 20.279a10 10 0 0 1-2.69-2.7")
  ],
  "circle-dot": [
    ["circle", { "cx": "12", "cy": "12", "r": "1" }],
    circleOutline
  ],
  "eye": [
    path("M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"),
    ["circle", { "cx": "12", "cy": "12", "r": "3" }]
  ],
  "file-diff": [
    fileOutline,
    path("M9 10h6"),
    path("M12 13V7"),
    path("M9 17h6")
  ],
  "folder-open": [
    path("m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2")
  ],
  "map-pin": [
    path("M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"),
    ["circle", { "cx": "12", "cy": "10", "r": "3" }]
  ],
  "notebook-text": [
    path("M2 6h4"),
    path("M2 10h4"),
    path("M2 14h4"),
    path("M2 18h4"),
    ["rect", { "width": "16", "height": "20", "x": "4", "y": "2", "rx": "2" }],
    path("M9.5 8h5"),
    path("M9.5 12H16"),
    path("M9.5 16H14")
  ],
  "panel-left": [
    squareOutline,
    path("M9 3v18")
  ],
  "panel-right": [
    squareOutline,
    path("M15 3v18")
  ],
  "refresh-cw": [
    path("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"),
    path("M21 3v5h-5"),
    path("M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"),
    path("M8 16H3v5")
  ],
  "smartphone": [
    ["rect", { "width": "14", "height": "20", "x": "5", "y": "2", "rx": "2", "ry": "2" }],
    path("M12 18h.01")
  ],
  "undo-2": [
    path("M9 14 4 9l5-5"),
    path("M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11")
  ],
  "upload": [
    path("M12 3v12"),
    path("m17 8-5-5-5 5"),
    path("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4")
  ]
};
