# shellcheck shell=sh
# Sourced, never executed: removes the repository variables git exports into a hook. A test that
# runs `git` in a temporary fixture would otherwise resolve the real repository (from a worktree,
# it writes into it). Sourced by .husky/pre-push.

unset GIT_DIR
unset GIT_COMMON_DIR
unset GIT_WORK_TREE
unset GIT_INDEX_FILE
unset GIT_PREFIX
unset GIT_OBJECT_DIRECTORY
unset GIT_ALTERNATE_OBJECT_DIRECTORIES
unset GIT_NAMESPACE
