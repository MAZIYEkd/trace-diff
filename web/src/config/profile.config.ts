export interface SuiteProject {
  id: string;
  label: string;
  url: string;
  repoUrl: string;
}

export const PROFILE_CONFIG = {
  displayName: 'MA ZIYE',
  githubHandle: 'MAZIYEkd',
  alternateHandle: 'bbchanchannel',
  affiliation: 'M.S. Student @ Kyushu University',
  homeUrl: 'https://maziyekd.github.io/',
  repoId: 'trace-diff',
  repoUrl: 'https://github.com/MAZIYEkd/trace-diff',
  liveUrl: 'https://maziyekd.github.io/trace-diff/',
  suite: [
    {
      id: 'kv-lab',
      label: 'kv-lab',
      url: 'https://maziyekd.github.io/kv-lab/',
      repoUrl: 'https://github.com/MAZIYEkd/kv-lab',
    },
    {
      id: 'trace-diff',
      label: 'trace-diff',
      url: 'https://maziyekd.github.io/trace-diff/',
      repoUrl: 'https://github.com/MAZIYEkd/trace-diff',
    },
    {
      id: 'aegis-flow',
      label: 'aegis-flow',
      url: 'https://maziyekd.github.io/aegis-flow/',
      repoUrl: 'https://github.com/MAZIYEkd/aegis-flow',
    },
    {
      id: 'prism-rag',
      label: 'prism-rag',
      url: 'https://maziyekd.github.io/prism-rag/',
      repoUrl: 'https://github.com/MAZIYEkd/prism-rag',
    },
    {
      id: 'sentinel-eval',
      label: 'sentinel-eval',
      url: 'https://maziyekd.github.io/sentinel-eval/',
      repoUrl: 'https://github.com/MAZIYEkd/sentinel-eval',
    },
  ] satisfies SuiteProject[],
} as const;
