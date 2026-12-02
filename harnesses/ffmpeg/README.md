# GitHub → executable video capability

The first supported compiler class is a reviewed native video CLI recipe. Input is the [FFmpeg GitHub repository](https://github.com/FFmpeg/FFmpeg), pinned to `n9.1`, commit `74e4393595cf2b5857f0da925c4e0dd74ea306e5`. Unknown repositories are refused. This is a working source-to-capability path for one supported tool, not a claim that a model can safely integrate any repository.

## Use

Install ExoSkill, GitHub CLI, and a local Docker daemon. Replace `/path/to/project` with your workspace directory.

```sh
exoskill harness import https://github.com/FFmpeg/FFmpeg --root /path/to/project
exoskill harness video video_generate --root /path/to/project --args '{"output":"input.mp4","duration":2}'
exoskill harness video video_transform --root /path/to/project --args '{"input":"input.mp4","output":"small.mp4","operation":"resize","width":160,"height":90}'
exoskill harness verify-video --root /path/to/project
exoskill harness video-status --root /path/to/project
```

`import` downloads the exact archive using GitHub CLI and verifies its SHA-256 before inspecting it. `--archive FILE` accepts a previously downloaded copy only when its bytes match the same pin. No arbitrary ref override or repository-provided install script runs on the host.

The project and pack's staging location must be shared with Docker. On macOS, Docker/Colima may share the home directory while excluding `/var/folders` and `/private/tmp`. Staging stays under `.harnesses` beside the installed pack; a missing bind source is a hard failure, not a switch to host execution. The initial recipe supports a **Linux arm64 Docker daemon** on macOS or Linux. Other architectures require a separately pinned recipe. Remote Docker contexts are unsupported.

## Discover → isolate → integrate → validate

1. **Discover:** inspect selected regular files in the pinned archive as data: install instructions, build configuration, license files and CLI implementation. Record source hashes, dependency/interface evidence, selected configure controls, and remaining limits. This does not establish all intended behavior or side effects.
2. **Prepare:** build a separate dependency image from a digest-pinned Node/Debian base. Only this trusted distribution-dependency stage has network access. It installs `build-essential`, `pkg-config`, and `zlib1g-dev`. Capture actual package versions, compiler configuration and dynamic library links.
3. **Build:** unpack and compile upstream source in an offline container as UID/GID 65534. Drop capabilities, set no-new-privileges, use a read-only root, restrict CPU/memory/process/file size, and mount only the source archive, reviewed build script, and scratch result directory. Compiler probes execute inside bounded `/work` tmpfs; `/tmp` stays noexec. No credentials, project directory or Docker socket enter this container.
4. **Integrate:** capture the built FFmpeg/FFprobe binaries in an immutable runtime image and export `runtime-image.tar`. Generate standalone MCP server/runtime modules, typed tools, optional skill, and Claude/Codex configurations. Modules use Node built-ins; the installed pack does not require this checkout or its `node_modules`.
5. **Validate:** actually generate a test clip, resize it, inspect dimensions and duration, and fully decode the output. Exercise real isolation probes and denied paths. Keep artifact evidence separate from any ShipGate release verdict.

Sources and build scripts remain in the pack. Package downloads are resolved during dependency preparation; the resulting runtime is captured by image ID and archive hash. A new cold rebuild can use newer distribution packages and produce a different image. The exported pack is reusable; byte-identical source rebuilds are not claimed.

## Executable tools

The MCP server advertises tools directly. Loading `SKILL.md` is optional and does not enable or authorize execution.

| Tool | Supported work |
|---|---|
| `video_generate` | Silent test-pattern or red/blue MP4, bounded dimensions, duration and frame rate |
| `video_transform` | Resize, trim, grayscale, horizontal/vertical mirror, rotate clockwise, crop, change FPS, change speed, PNG thumbnail |
| `video_probe` | Local video dimensions, codec, frame rate and duration |

Inputs are local workspace files only. Video support is deliberately bounded: MPEG-4/H.264 decoding, MPEG-4 MP4 encoding and PNG thumbnails; no audio preservation, URL ingestion, arbitrary filters, shell arguments, external plugins, or output overwrite. Inputs/outputs are capped at 128 MiB, video dimensions at 1920×1920, and input duration at 60 seconds. Jobs have a 60-second process deadline. Parent output directories must already exist. Traversal, reserved project directories, symlink paths, unknown fields and invalid numeric options are refused.

The decoder configuration includes H.264; the current executed media demo covers MPEG-4 input and PNG output, not H.264 fixtures.

Each job gets one staged input and a fresh writable scratch output directory. It cannot see the user's project or credentials through these mounts. FFmpeg network support is disabled at compilation and Docker networking is disabled at execution. Outputs must be bounded regular files, pass metadata checks and fully decode before publication with exclusive creation. Container names are unique; timeout cleanup targets only that invocation.

This is a Docker isolation boundary, not a defense against a compromised host kernel/daemon or an owner deliberately modifying trusted adapter code. Local manifests and validation reports are unsigned. Imported packs are not arbitrary host-code plugins: installation checks that adapter modules match this compiler's trusted implementation. No host execution fallback exists.

## Install and reuse

The resulting directory is `.harnesses/ffmpeg-video`. Keep the whole pack, including its exported runtime, to transport it to another project on the supported platform:

```sh
exoskill harness install-video /path/to/existing/.harnesses/ffmpeg-video --root /path/to/second-project
```

Installation validates all inventoried artifacts, checks the adapter version, restores the image from its captured archive when absent, and emits new project-specific MCP configuration. It never overwrites an installed pack or merges into global agent settings. Pack artifacts persist on disk across agent sessions; large generated pack directories are ignored by this development repository's Git configuration.

The local milestone also provides `.harnesses/ffmpeg-video.harness.tar.gz`: a portable pack archive with project-specific host configurations excluded. Extract it into a chosen directory, then run `install-video` on the extracted `ffmpeg-video` folder. No publication or global host registration is implied.

Generated `claude.mcp.json` contains `mcpServers`; `codex.mcp.toml` contains `[mcp_servers.ffmpeg-video]`. Both launch `node /pack/mcp.js --workspace /project`. Review and register the configuration with the chosen host. Codex also supports `codex mcp add NAME -- COMMAND...` (checked against the installed CLI's help). Host registration/activation is not established by generating these files. The video pack supplies executable MCP tools, not completion hooks. Docker restrictions apply regardless of which compatible MCP client calls it.

## Validation and benchmark

After importing into this checkout:

```sh
npm run demo:video
```

The demo calls all ten transforms through the generated standalone MCP adapter using an independent JSON-RPC client. The judge checks metadata and decoded pixels, then the demo installs and executes the pack in a second temporary project. Results and a resized MP4 are saved under `.harnesses/video-demo-result.json` and `.harnesses/video-demo-output.mp4`. No live Claude/Codex session is implied.

The original judge-sensitivity run checked unchanged outputs for all ten tasks, a flat grayscale clip, the wrong crop, and a missing output. The protocol requires the judge to reject those cases before counting model trials.

[Benchmark protocol](../../bench/video-capability/PROTOCOL.md) defines a fair ordinary-agent baseline, ten tasks, input freezing, setup/execution/token/cost accounting and repeated-use reporting. Deterministic demo timing is not an agent benchmark or demonstrated savings. Preparation records explicitly label warm dependency caches and supplied source archives; those timings exclude prior setup/download work. Paid model trials have not been run.

Subsystem tests and media checks are evidence only. ShipGate release verification remains separate; no SHIP verdict is supplied by this pack.
