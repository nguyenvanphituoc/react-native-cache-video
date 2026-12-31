# Documentation index

Where to find what. The project overview, installation and usage scenarios are in the [root README](../README.md).

## For users

- [configuration.md](configuration.md): every option of `CoreConfig`, the calls on the manager, key rules, provider and prefetch options
- [security.md](security.md): what the local server does, what the core checks, what it does not protect against
- [hls-and-ranges.md](hls-and-ranges.md): how prefetch treats master playlists, and byte ranges
- [performance.md](performance.md): what was measured, and what was not
- [known-issues.md](known-issues.md): known limitations
- [migration-rust-core.md](migration-rust-core.md): upgrading from 0.8.1, and how to stay on it
- [../CHANGELOG.md](../CHANGELOG.md): release history

## For contributors

- [../CONTRIBUTING.md](../CONTRIBUTING.md): development workflow, commit messages, the 300-line file limit, publishing
- [../REVIEW.md](../REVIEW.md): guidance for automated code review
- [device-verification-runbook.md](device-verification-runbook.md): verifying a change on devices
- [android-download-device-verification-runbook.md](android-download-device-verification-runbook.md): the Android streamed-download check on a device
- [stacks/library-react-native.md](stacks/library-react-native.md): the stack profile (layers, rules, verification, known gaps)
- [stacks/research/react-native-library.md](stacks/research/react-native-library.md): research notes behind the stack profile

## Architecture

- [architecture.md](architecture.md): how it works, the core's layout, flow diagrams, supported architecture
- [architecture-diagrams.md](architecture-diagrams.md): the control surface, and the path from React Native to native code
- [../rust/README.md](../rust/README.md): the Rust core

## History

- [baseline/](baseline/): measurements and reports of the Rust core work (performance, device matrices, security test, go/no-go)
- [planning/](planning/): plans, including the HLS caching completion plan, the New Architecture migration plan and the 300-line refactor plan
- [stacks/](stacks/): the stack profile and its research
