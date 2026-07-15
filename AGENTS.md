# Helmline Studio engineering guidance

- Studio is the shared desktop workspace for every software-delivery role.
- Product, architecture, testing, decisions, exceptions, and enterprise tool adapters belong here.
- Do not build a general-purpose coding agent or code editor into Studio.
- Coding remains in Claude Code, Claude Desktop, Codex, and established IDE environments.
- Keep Electron renderer sandboxed. Shell, credentials, local CLI, and external tools run through narrow main-process or utility-process APIs.
- Studio may connect to either an independent Local Kernel or a Remote Kernel. It must not own Kernel persistence.

