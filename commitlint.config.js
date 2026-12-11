// Conventional Commits: semantic-release reads them to pick the version and write the notes.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [
      2,
      'always',
      ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'],
    ],
    'header-max-length': [1, 'always', 100],
    // Subjects may start with an identifier (`feat(sync-api): …`).
    'subject-case': [0],
  },
}
