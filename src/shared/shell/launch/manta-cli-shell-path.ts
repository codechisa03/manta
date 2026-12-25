// Login profiles can rebuild PATH; re-add Manta's CLI first and Manta's own agent copies last.
export const MANTA_CLI_POSIX_PATH_RESTORE = `if [ -n "\${MANTA_CLI_BIN_DIR:-}" ]; then
  case "\${PATH:-}" in
    "$MANTA_CLI_BIN_DIR"|"$MANTA_CLI_BIN_DIR":*) ;;
    *) export PATH="$MANTA_CLI_BIN_DIR\${PATH:+:$PATH}" ;;
  esac
fi
if [ -n "\${MANTA_MANAGED_AGENT_PATH:-}" ]; then
  case ":\${PATH:-}:" in
    *":$MANTA_MANAGED_AGENT_PATH:"*) ;;
    *) export PATH="\${PATH:+$PATH:}$MANTA_MANAGED_AGENT_PATH" ;;
  esac
fi`

// Fish equivalent of MANTA_CLI_POSIX_PATH_RESTORE; never uses bare fish_add_path (which mutates universal $fish_user_paths).
export const MANTA_CLI_FISH_PATH_RESTORE = `if set -q MANTA_CLI_BIN_DIR; and test -n "$MANTA_CLI_BIN_DIR"
  if not set -q PATH[1]; or test "x$PATH[1]" != "x$MANTA_CLI_BIN_DIR"
    set -l _manta_path_rest
    for _manta_path_entry in $PATH
      if test "x$_manta_path_entry" != "x$MANTA_CLI_BIN_DIR"
        set -a _manta_path_rest "$_manta_path_entry"
      end
    end
    set -gx PATH "$MANTA_CLI_BIN_DIR" $_manta_path_rest
  end
end
if set -q MANTA_MANAGED_AGENT_PATH
  for _manta_agent_dir in $MANTA_MANAGED_AGENT_PATH
    if test -n "$_manta_agent_dir"; and not contains -- "$_manta_agent_dir" $PATH
      set -gx PATH $PATH "$_manta_agent_dir"
    end
  end
end`
