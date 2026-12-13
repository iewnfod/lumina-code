/**
 * Pure syntax-highlighting support for fenced Markdown code blocks
 * (no React, no DOM, no bundler-only imports) — language label formatting,
 * highlight.js alias resolution, size guardrails and engine-injected
 * highlighting. Node-tested in codeHighlightSupport.test.ts.
 */

/** Maximum inline lines shown inside a fenced code block before clamping
 * its height and showing the expand-to-modal button in the header. */
export const CODE_BLOCK_MAX_LINES = 20;

/** Skip highlighting beyond these bounds so massive pastes or minified
 * payloads never stall the UI thread while streaming or opening history. */
export const MAX_HIGHLIGHT_CHARS = 50_000;
export const MAX_HIGHLIGHT_LINES = 1500;

/** Minimal HAST node shape emitted by lowlight (compatible with hast Root). */
export interface HighlightHastNode {
    type: string;
    value?: string;
    tagName?: string;
    properties?: Record<string, unknown>;
    children?: HighlightHastNode[];
}

/** Structural subset of lowlight used by CodeBlock (injected for tests). */
export interface HighlightEngine {
    registered(lang: string): boolean;
    highlight(lang: string, value: string): {children: HighlightHastNode[]};
}

const PLAIN_LANGUAGES = new Set(["text", "txt", "plain", "plaintext", "none"]);

const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
    ts: "TypeScript",
    typescript: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    javascript: "JavaScript",
    jsx: "JSX",
    mjs: "JavaScript",
    cjs: "JavaScript",
    py: "Python",
    python: "Python",
    rs: "Rust",
    rust: "Rust",
    go: "Go",
    golang: "Go",
    java: "Java",
    kt: "Kotlin",
    kotlin: "Kotlin",
    swift: "Swift",
    c: "C",
    h: "C",
    cpp: "C++",
    "c++": "C++",
    cc: "C++",
    cxx: "C++",
    hpp: "C++",
    cs: "C#",
    "c#": "C#",
    csharp: "C#",
    rb: "Ruby",
    ruby: "Ruby",
    php: "PHP",
    sh: "Shell",
    shell: "Shell",
    bash: "Bash",
    zsh: "Zsh",
    fish: "Fish",
    ps1: "PowerShell",
    pwsh: "PowerShell",
    powershell: "PowerShell",
    bat: "Batch",
    cmd: "Batch",
    html: "HTML",
    htm: "HTML",
    xml: "XML",
    svg: "SVG",
    css: "CSS",
    scss: "SCSS",
    sass: "Sass",
    less: "Less",
    vue: "Vue",
    svelte: "Svelte",
    json: "JSON",
    jsonc: "JSONC",
    json5: "JSON5",
    yaml: "YAML",
    yml: "YAML",
    toml: "TOML",
    ini: "INI",
    env: "ENV",
    dotenv: "ENV",
    sql: "SQL",
    graphql: "GraphQL",
    gql: "GraphQL",
    md: "Markdown",
    markdown: "Markdown",
    mdx: "MDX",
    diff: "Diff",
    patch: "Diff",
    dockerfile: "Dockerfile",
    docker: "Dockerfile",
    makefile: "Makefile",
    make: "Makefile",
    cmake: "CMake",
    lua: "Lua",
    perl: "Perl",
    r: "R",
    dart: "Dart",
    elixir: "Elixir",
    ex: "Elixir",
    erlang: "Erlang",
    haskell: "Haskell",
    hs: "Haskell",
    scala: "Scala",
    zig: "Zig",
    nix: "Nix",
    proto: "Protobuf",
    protobuf: "Protobuf",
    latex: "LaTeX",
    tex: "LaTeX",
    http: "HTTP",
    nginx: "Nginx",
    wasm: "WebAssembly",
    objc: "Objective-C",
    objectivec: "Objective-C",
    arkts: "ArkTS",
    ets: "ArkTS",
};

/** Ordered fallback candidates for common Markdown fence tags that may not
 * be registered verbatim in highlight.js/lowlight. */
const LANGUAGE_FALLBACKS: Record<string, readonly string[]> = {
    tsx: ["tsx", "typescript"],
    jsx: ["jsx", "javascript"],
    mjs: ["javascript"],
    cjs: ["javascript"],
    arkts: ["typescript"],
    ets: ["typescript"],
    py: ["py", "python"],
    rs: ["rs", "rust"],
    golang: ["go"],
    kt: ["kt", "kotlin"],
    "c++": ["cpp"],
    cc: ["cpp"],
    cxx: ["cpp"],
    hpp: ["cpp"],
    h: ["c", "cpp"],
    "c#": ["csharp"],
    cs: ["cs", "csharp"],
    rb: ["rb", "ruby"],
    sh: ["sh", "bash"],
    shell: ["shell", "bash"],
    zsh: ["zsh", "bash"],
    fish: ["fish", "bash"],
    ps1: ["powershell"],
    pwsh: ["powershell"],
    bat: ["dos"],
    cmd: ["dos"],
    htm: ["xml"],
    html: ["html", "xml"],
    svg: ["xml"],
    svelte: ["svelte", "xml"],
    astro: ["astro", "xml"],
    jsonc: ["jsonc", "json"],
    json5: ["json5", "json"],
    yml: ["yml", "yaml"],
    toml: ["toml", "ini"],
    env: ["ini", "bash"],
    dotenv: ["ini", "bash"],
    gql: ["graphql"],
    md: ["md", "markdown"],
    mdx: ["mdx", "markdown"],
    patch: ["diff"],
    docker: ["dockerfile"],
    make: ["makefile"],
    ex: ["elixir"],
    hs: ["haskell"],
    proto: ["protobuf"],
    tex: ["latex"],
    objc: ["objectivec"],
};

/** Format a fenced-block language tag for the card header's left label.
 * Returns null for missing or plain-text tags so the caller can render its
 * localized "Plain text" label. */
export function formatCodeLanguageLabel(rawLang: string | null): string | null {
    if (rawLang === null) return null;
    const trimmed = rawLang.trim();
    if (trimmed === "") return null;
    const lower = trimmed.toLowerCase();
    if (PLAIN_LANGUAGES.has(lower)) return null;
    return LANGUAGE_DISPLAY_NAMES[lower] ?? trimmed;
}

/** Resolve a fenced-block language tag against the highlighter's registered
 * language table. Returns null for empty, plain-text, or unknown languages
 * (never falls back to highlightAuto, which is slow and misclassifies logs). */
export function resolveHighlightLanguage(
    rawLang: string | null,
    isRegistered: (lang: string) => boolean,
): string | null {
    if (rawLang === null) return null;
    const lower = rawLang.trim().toLowerCase();
    if (lower === "" || PLAIN_LANGUAGES.has(lower)) return null;

    const candidates = LANGUAGE_FALLBACKS[lower];
    if (candidates) {
        for (const candidate of candidates) {
            if (isRegistered(candidate)) return candidate;
        }
        return null;
    }
    return isRegistered(lower) ? lower : null;
}

/** Count lines in normalized code text (empty string = 0). */
export function countCodeLines(code: string): number {
    if (code.length === 0) return 0;
    let lines = 1;
    for (let i = 0; i < code.length; i++) {
        if (code.charCodeAt(i) === 10) lines++;
    }
    return lines;
}

/** Build the newline-joined 1-based line-number column text for `lineCount`
 * lines (0 lines → empty string). Rendered as a single text node so long
 * blocks add O(1) DOM nodes for the gutter. */
export function formatLineNumbers(lineCount: number): string {
    if (lineCount <= 0) return "";
    const parts: string[] = new Array(lineCount);
    for (let i = 0; i < lineCount; i++) parts[i] = String(i + 1);
    return parts.join("\n");
}

/** Guardrail preventing syntax highlighting on empty or huge blocks. */
export function shouldHighlightCode(code: string): boolean {
    if (code.length === 0 || code.length > MAX_HIGHLIGHT_CHARS) return false;
    let lines = 1;
    for (let i = 0; i < code.length; i++) {
        if (code.charCodeAt(i) === 10) {
            lines++;
            if (lines > MAX_HIGHLIGHT_LINES) return false;
        }
    }
    return true;
}

/** Highlight `code` through `engine`, returning the HAST child nodes or
 * null when plain-text fallback should be used. */
export function highlightWithEngine(
    code: string,
    rawLang: string | null,
    engine: HighlightEngine,
): HighlightHastNode[] | null {
    if (!shouldHighlightCode(code)) return null;
    const resolved = resolveHighlightLanguage(rawLang, (lang) => engine.registered(lang));
    if (resolved === null) return null;
    try {
        return engine.highlight(resolved, code).children;
    } catch {
        return null;
    }
}
