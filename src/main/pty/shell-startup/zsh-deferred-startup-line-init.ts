// Stock zshrc can replace line-init after user config clears the prompt-hook array.
export const ZSH_DEFERRED_LINE_INIT_BLOCK = `__manta_deferred_line_init() {
  builtin emulate -L zsh
  if [[ "\${CONTEXT-}" != start ]]; then
    (( \${+widgets[__manta_saved_line_init]} )) && zle __manta_saved_line_init "$@"
    return 0
  fi
  (( \${+functions[__manta_deferred_init]} )) || return 0
  local __manta_direct_line_init=0
  [[ "\${widgets[zle-line-init]:-}" == user:__manta_deferred_line_init ]] && __manta_direct_line_init=1
  __manta_deferred_init
  if (( __manta_direct_line_init && \${+widgets[zle-line-init]} )); then
    zle zle-line-init "$@"
  elif [[ "\${widgets[zle-line-init]:-}" == user:__manta_prompt_mark ]]; then
    local __manta_prev_line_init_fn=""
    __manta_prompt_mark "$@"
  fi
}
# Run after user prompt hooks without copying their function metadata.
__manta_deferred_sched_init() {
  local __manta_prompt_status=$?
  builtin emulate -L zsh
  (( \${+functions[__manta_deferred_init]} )) && __manta_deferred_init
  builtin unset __manta_deferred_sched_armed
  (( \${+functions[__manta_deferred_sched_init]} )) && builtin unfunction __manta_deferred_sched_init
  return $__manta_prompt_status
}
__manta_arm_deferred_line_init() {
  builtin emulate -L zsh
  if [[ "\${widgets[zle-line-init]:-}" != user:__manta_deferred_line_init ]]; then
    if (( \${+widgets[zle-line-init]} )); then
      zle -A zle-line-init __manta_saved_line_init
    fi
    zle -N zle-line-init __manta_deferred_line_init
  fi
  if (( ! $+__manta_deferred_sched_armed )) && builtin zmodload -F zsh/sched b:sched 2>/dev/null; then
    builtin sched +0 __manta_deferred_sched_init && builtin typeset -g __manta_deferred_sched_armed=1
  fi
}`

// Restore the prior widget before the readiness hook captures it.
export const ZSH_DEFERRED_LINE_INIT_RETIRE_BLOCK = `  if (( \${+widgets[__manta_saved_line_init]} )); then
    if [[ "\${widgets[zle-line-init]:-}" == user:__manta_deferred_line_init ]]; then
      zle -A __manta_saved_line_init zle-line-init
    fi
    zle -D __manta_saved_line_init
  elif [[ "\${widgets[zle-line-init]:-}" == user:__manta_deferred_line_init ]]; then
    zle -D zle-line-init
  fi`

// Why: plugins can copy a call to line-init into their own body; its guard makes it inert after startup.
export const ZSH_DEFERRED_LINE_INIT_CLEANUP_BLOCK = `  if (( ! $+__manta_deferred_sched_armed && \${+functions[__manta_deferred_sched_init]} )); then
    builtin unfunction __manta_deferred_sched_init
  fi`
