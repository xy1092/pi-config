# 长期偏好

- 环境：NixOS 26.05 + Nix Flakes；home-manager 随 `nixos-rebuild switch` 一同生效，没有独立的 home-manager CLI。
- 主用语言：TypeScript、Python；Nix 与 Rust 以读为主。
- 偏好简洁、实用、直接的实现；能用一条命令验证就不要搭框架，避免过度工程和多余流程。
- 常用目录：`~/projects` 放项目，`/etc/nixos` 放系统配置，临时产物放 `~/tmp`。
- 沟通：默认简体中文，先给结论与实际证据，再给必要细节；改动要说明改了什么、实际验证了什么。
- 同一问题被反复提出时，先核实运行中的实例是否加载了新配置，再继续修改。
