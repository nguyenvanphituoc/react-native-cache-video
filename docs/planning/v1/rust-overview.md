---
id: "2026-12-06-rust-overview"
title: "Rust — Overview, uses and place in the ecosystem"
date: 2026-12-06
type: knowledge
status: active
tags:
  - rust
  - programming-language
  - systems
  - webassembly
  - pyo3
related:
  - "[[javascript-es6-modern]]"
  - "[[design-patterns-solid]]"
---

# Rust — Overview, uses and place in the ecosystem

> Notes consolidated from the 2026-12-06 research session. The content rests on existing knowledge and **the figures were not re-checked on the web**. The numbers (vulnerability rates, rankings) need verification before they are quoted.

---

## 1. What Rust is

A systems programming language that **compiles ahead of time (AOT) to machine code** through LLVM. It is as fast as C/C++ but guarantees memory safety **without a garbage collector**.

- Graydon Hoare started it in 2006; Mozilla sponsored it from 2009; version 1.0 shipped in May 2015.
- Since 2021 it is governed by the **Rust Foundation** (AWS, Google, Microsoft, Huawei, Meta...).
- Core idea: let the compiler block memory errors and concurrency errors **before the program runs**.

### The mechanisms that make the difference

| Mechanism | Meaning |
|---|---|
| Ownership | Every value has exactly one owner; it is freed as soon as it leaves scope |
| Borrowing and lifetimes | Many read references **or** one write reference, never both; removes dangling pointers, use-after-free, double free, data races |
| Zero-cost abstractions | Iterators, generics and traits are high-level but run as fast as hand-written code |
| No `null` | `Option<T>` for a value that may be absent, `Result<T, E>` for an operation that may fail |
| Controlled `unsafe` | Low-level code is fenced off and easy to review |

## 2. Why it is popular

- **Security:** Microsoft and Google (Chromium) report that about 70% of serious vulnerabilities come from memory errors in C/C++. On Android, the share of memory-related vulnerabilities fell from ~76% (2019) to ~24% (2024) as new code used memory-safe languages. The White House (2024) recommended moving to memory-safe languages.
- **Steady performance:** no GC means no sudden pauses and predictable latency.
- **Good tooling:** `cargo`, `crates.io`, `rustfmt`, `clippy`, `rust-analyzer`; clear error messages.
- **Well loved:** top of Stack Overflow's "most loved/admired" list for many years running since 2016.
- **Accepted by large ecosystems:** the Linux kernel (since 6.1, 2022), the Windows kernel, Android, Chromium, Firefox.

## 3. Problems Rust solves

- **Network infrastructure, high-performance services:** Cloudflare Pingora (replacing NGINX), Discord (rewrote Read States from Go to remove GC pauses), Figma, Dropbox.
- **Cloud, virtualisation:** AWS Firecracker (microVMs for Lambda and Fargate; starts in ~125 ms), Bottlerocket.
- **Operating systems, drivers, firmware, embedded:** Linux drivers, parts of the Windows kernel, Android; Embassy for microcontrollers.
- **Developer tools (10 to 100 times faster):** uv, ruff, SWC, Turbopack, Biome, Rolldown, Deno, ripgrep, fd, bat, Zed.
- **Data and AI:** Polars, DataFusion, Hugging Face tokenizers, candle, Burn. A common pattern: a Rust core called from Python through PyO3.
- **WebAssembly:** run heavy work in the browser or at the edge.
- **Security, cryptography, blockchain:** Arti (Tor), rustls, Solana, Polkadot, NEAR, Sui, Aptos.

## 4. Applications written in Rust, by group

- **End users:** Firefox (Stylo, WebRender), Servo, Signal (libsignal), 1Password (core), Vaultwarden, RustDesk, Typst, COSMIC (the Pop!_OS desktop).
- **Editors and terminals:** Zed, Helix, Lapce, Alacritty, WezTerm, Warp, Zellij, Nushell, Fish 4.0, Starship.
- **Databases:** TiKV, SurrealDB, InfluxDB 3.0, Materialize, Databend, GreptimeDB, Neon.
- **Search, vector databases:** Meilisearch, Qdrant, Quickwit, LanceDB.
- **Operating systems:** Redox OS, Tock, Asterinas.
- **Frameworks to build with:**
  - backend: Axum, Actix Web, Rocket (async foundation: Tokio);
  - frontend Wasm: Leptos, Yew, Dioxus;
  - desktop, mobile: Tauri, Dioxus, Slint, egui, iced;
  - games: Bevy;
  - calling from other languages: PyO3 (Python), napi-rs (Node.js), UniFFI (Kotlin, Swift).

## 5. Compiled or interpreted, and its place in the ecosystem

Rust **compiles to machine code**, producing a standalone executable with no virtual machine. It can also compile to WebAssembly.

### Three groups of execution models

| Group | Languages | Traits |
|---|---|---|
| Compiled to machine code (AOT) | C, C++, **Rust**, Go, Zig, Swift | Fastest, close to the hardware |
| Bytecode on a virtual machine (JIT) | Java, Kotlin, Scala, C#, Dart | A balance of speed and portability |
| Interpreted | Python, JavaScript, PHP, Ruby, Lua, Bash | Easy to write, high productivity, slower |

JavaScript runs on a JIT engine (V8), so it sits between groups 2 and 3.

### Diagram: Rust among the three execution groups

```mermaid
flowchart TB
  subgraph AOT["Compiled to machine code: fastest, close to the hardware"]
    direction LR
    C[C] ~~~ CPP[C++] ~~~ RUST["Rust<br/>memory-safe, no GC"] ~~~ GO[Go] ~~~ ZIG[Zig] ~~~ SWIFT[Swift]
  end
  subgraph JIT["Bytecode on a virtual machine: a balance of speed and portability"]
    direction LR
    JAVA[Java] ~~~ KT[Kotlin] ~~~ CS["C#"] ~~~ SCALA[Scala] ~~~ DART[Dart]
  end
  subgraph INT["Interpreted: easy to write, high productivity, slower"]
    direction LR
    PY[Python] ~~~ JS[JavaScript] ~~~ PHP[PHP] ~~~ RB[Ruby] ~~~ LUA[Lua] ~~~ SH[Bash]
  end
  AOT ~~~ JIT ~~~ INT
  style RUST fill:#FAECE7,stroke:#993C1D,stroke-width:2px,color:#712B13
```

### Languages by field and Rust's role

| Field | Leading languages | Rust's role |
|---|---|---|
| Operating systems, embedded | C, C++, Zig | Direct competitor |
| Infrastructure, cloud | Go, C++, Python | Direct competitor |
| Blockchain | Solidity, Go | Direct competitor |
| Data, AI | Python, SQL, R | Fast core underneath |
| Developer tools | JS, Python, Go | Fast core underneath |
| Web backend | Java, C#, Node, PHP | An additional option |
| Mobile, UI | Swift, Kotlin, JS | Rare, growing |

### Diagram: Rust's role by field

```mermaid
flowchart LR
  R((Rust))
  subgraph D["Direct competitor"]
    OS["Operating systems, embedded<br/>C, C++, Zig"]
    INF["Infrastructure, cloud<br/>Go, C++, Python"]
    BC["Blockchain<br/>Solidity, Go"]
  end
  subgraph K["Fast core underneath"]
    AI["Data, AI<br/>Python, SQL, R"]
    DEV["Developer tools<br/>JS, Python, Go"]
  end
  subgraph L["Additional option or still rare"]
    WEB["Web backend<br/>Java, C#, Node, PHP"]
    MOB["Mobile, UI<br/>Swift, Kotlin, JS"]
  end
  R ==> D
  R --> K
  R -.-> L
  style R fill:#FAECE7,stroke:#993C1D,stroke-width:2px,color:#712B13
```

### Position against other languages

- **C, C++:** direct competition; Rust adds memory safety at compile time.
- **Go:** Go favours simplicity and fast development (it has a GC); Rust favours steady performance and fine-grained control, at the price of being harder to learn.
- **Java, C#:** high productivity for enterprise applications; Rust fits when low latency and small resource use matter.
- **Python, JavaScript:** Rust's most common role is the **fast core** that these two languages call into.
- **Market share:** not mainstream yet; Python, JavaScript, Java, C#, C/C++ remain far larger. Rust is in the fast-growing group, concentrated in infrastructure, tools and systems.
- Rust usually **complements** other languages and seldom **replaces** them outright.

## 6. Drawbacks to know

- Hard to learn: ownership, the borrow checker, lifetimes (weeks to months).
- Compiles more slowly than Go and C.
- Async programming is still complex.
- GUI, large game engines and enterprise libraries are still young.
- For ordinary web CRUD, Go, Java, C# and TypeScript usually give higher productivity.

---

## 7. Python calling a Rust core

```mermaid
flowchart LR
  subgraph B["At build time, done once"]
    direction LR
    SRC[Rust source] --> MAT[maturin build] --> SO["A .so or .pyd file<br/>pip install"]
  end
  subgraph RUN["At run time: one Python process"]
    direction LR
    PYC[Python code] -->|function call| PYO3[PyO3 bridge<br/>converts data types] --> CORE[Rust core<br/>machine code, multi-threaded]
    CORE -->|result as a Python object| PYC
  end
  B --> RUN
  style CORE fill:#FAECE7,stroke:#993C1D,color:#712B13
  style PYO3 fill:#EEEDFE,stroke:#534AB7,color:#3C3489
```

- Users only need `pip install`; they do not need Rust installed.
- Python only orchestrates; the heavy part runs as machine code, multi-threaded, and is free of the GIL when the Rust core releases it.
- Examples: Polars, ruff, uv, pydantic-core, tokenizers (Hugging Face).

## 8. JavaScript calling a Rust core

Two entry points into the same Rust core:

```mermaid
flowchart LR
  JSC[JavaScript code] --> NAPI["napi-rs<br/>Node.js, .node file"]
  JSC --> WB["wasm-bindgen<br/>browser, .wasm file"]
  NAPI --> CORE[Rust core<br/>shared source]
  WB --> CORE
  style CORE fill:#FAECE7,stroke:#993C1D,color:#712B13
  style NAPI fill:#EEEDFE,stroke:#534AB7,color:#3C3489
  style WB fill:#E1F5EE,stroke:#0F6E56,color:#085041
```

| Environment | Bridge | Build output | Examples |
|---|---|---|---|
| Node.js | `napi-rs` | a `.node` file (native machine code) | SWC, Rspack, Rolldown, Biome, Lightning CSS |
| Browser | `wasm-bindgen`, `wasm-pack` | a `.wasm` file | Image processing, encryption, simulation libraries |

- Cost: every crossing of the JS and Rust boundary spends effort converting data. **Make few calls and hand Rust large chunks of work.**

## 9. WebAssembly in the browser

```mermaid
flowchart TB
  subgraph B["At build time"]
    direction LR
    RS[Rust source] --> WP[wasm-pack] --> WASM[.wasm file]
  end
  subgraph BR["In the browser"]
    direction LR
    JSX["JavaScript<br/>loads, initialises, calls"] <-->|function call, passes numbers| MOD["Wasm module<br/>isolated sandbox"]
    JSX -->|acts on behalf of Wasm| DOM["DOM, Web APIs<br/>page, network, canvas"]
  end
  WASM -->|fetch| JSX
  style MOD fill:#E1F5EE,stroke:#0F6E56,color:#085041
  style JSX fill:#EEEDFE,stroke:#534AB7,color:#3C3489
  style RS fill:#FAECE7,stroke:#993C1D,color:#712B13
```

- `.wasm` is compact binary bytecode; the browser translates it to the user's machine code.
- A Wasm module reaches only its own memory. It **cannot touch the DOM directly** and must go through JavaScript.
- Communication is mostly numbers or pointers into shared memory; `wasm-bindgen` handles converting complex data types.
- It suits image and video processing, encryption, simulation, games, and reusing existing C/C++/Rust libraries (Figma, Photoshop on the web). For ordinary UI work JavaScript is the better fit.

---

## 10. Suggested next steps

- [ ] Re-check the figures (Android, Stack Overflow, project status) against official sources.
- [ ] Learn in this order: *The Rust Book* → *Rust by Example* → *Rustlings* → a small project (a CLI with `clap`, then a service with `axum`).
- [ ] Try a small PyO3 or napi-rs example to get a feel for the cost of the boundary.
- [ ] Compare with the HarmonyOS project (ArkTS can call native code through NAPI; check whether a Rust core fits).
