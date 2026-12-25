'use strict'
const {createHash} = require('node:crypto')
const requests = require('./required-parts')

function estimateEdit(before, cost) {
  if (typeof cost !== 'string' || (cost !== '' && !/^\d{1,7}(?:\.\d{1,2})?$/.test(cost))) throw Error('Invalid GBP estimate')
  const header = /^\uFEFF?---[ \t]*(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(before)
  if (!header) throw Error('Missing frontmatter')
  const [, nl, yaml] = header
  const start = before.indexOf('\n') + 1
  const value = cost === '' ? 'null' : Number(cost).toFixed(2)
  for (const key of ['estimated_unit_cost','currency','status','quantity_required']) {
    const matches = yaml.match(new RegExp('^'+key+'[ \\t]*:', 'gim')) || []
    if (matches.length > 1 || (matches.length && matches[0] !== key+':')) throw Error('Ambiguous '+key)
  }
  const line = /^estimated_unit_cost:[ \t]*([^\r\n]*)/m.exec(yaml)
  if (!line) return {index:start+yaml.length, remove:0, insert:nl+'estimated_unit_cost: '+value}
  const current = line[1].trim()
  if (!/^(?:null|~|['"]{2}|(['"]?)\d+(?:\.\d+)?\1)?$/i.test(current)) throw Error('Unsupported estimated_unit_cost')
  return {index:start+line.index, remove:line[0].length, insert:'estimated_unit_cost: '+value}
}

async function updateEstimate(ctx, input, cookie) {
  const id = input.alias
  if (typeof id !== 'string' || !id || id.length > 200) throw Error('Invalid note alias')
  const owned = await ctx.hdFetchJson('/api/v2/me/notes')
  const note = owned.find(n => (ctx.primaryAlias(n) || n.id || n.uuid) === id)
  if (!note) throw Error('Purchase note not owned')
  const tags = ctx.normalizeTags(note.tags)
  if (!requests.candidate(note, tags)) throw Error('Not a purchase request')
  const read = async () => {
    const raw = await ctx.hdFetchJson('/api/v2/notes/'+encodeURIComponent(id))
    if (typeof raw?.content !== 'string') throw Error('Missing note')
    return raw.content
  }
  const before = await read()
  if (createHash('sha256').update(before).digest('hex') !== input.revision) throw Error('Note changed; refresh Inventory')
  const item = requests.parse(before, note, id, ctx.HD2_URL, tags)
  if (item?.currency !== 'GBP') throw Error('Expected an open GBP purchase request')
  const edit = estimateEdit(before, input.cost)
  const after = before.slice(0, edit.index)+edit.insert+before.slice(edit.index+edit.remove)
  if (after !== before) {
    await require('./task-realtime').writeRealtime({
      base:ctx.HD2_URL, noteId:id, cookie, before, after, edits:[edit], verify:read
    })
  }
  return {ok:true}
}
module.exports = {updateEstimate, estimateEdit}
