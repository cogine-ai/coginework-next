import type { PublicReader } from '../../src/host/github-source.ts'

export const issue = 'https://github.com/example/inbox/issues/71'
export const thread = 'https://api.github.com/repos/example/inbox/issues/71'
export function sampleItem() {
  let checked = 0
  const reader: PublicReader = async (url) => {
    if (url === thread) {
      checked++
      return Response.json({
        number: 71,
        id: 71001,
        html_url: issue,
        title: '四月交付范围',
        state: checked === 1 ? 'open' : 'closed',
        body: checked === 1 ? '本期只核对华东 2350' : '新增华北 3250',
        comments: 1,
      })
    }
    if (url === thread + '/comments?per_page=100&page=1')
      return Response.json([
        {
          id: 10,
          user: { login: 'qa' },
          issue_url: thread,
          created_at: '2026-04-03',
          body: '退款按原单核对。',
        },
      ])
    return new Response(null, { status: 404 })
  }
  return reader
}
