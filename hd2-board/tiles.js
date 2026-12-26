'use strict'

const paths = {
  specs: 'M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h5',
  tasks: 'M3 6l2 2 4-5 M12 6h9 M3 15l2 2 4-5 M12 15h9',
  inventory: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4.3l9 5',
  builds: 'M3 4h18v13H3z M12 17v4 M8 21h8 M6 14h12',
  benchmarks: 'M3 20h18 M6 16v-5 M12 16V4 M18 16V8',
  marketplace: 'M3 10l2-7h14l2 7 M3 10q2 6 6 0 3 6 6 0 4 6 6 0 M5 13v8h14v-8 M10 21v-5h4v5',
  arrow: 'M4 12h16 M14 6l6 6-6 6'
}
const colours = {
  specs: '#465777', tasks: '#6c43bd', inventory: '#007867',
  builds: '#245fc4', benchmarks: '#aa5410', marketplace: '#b43168'
}
function favicon (id) {
  if (!Object.hasOwn(colours, id)) id = 'specs'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${colours[id]}"/><path transform="translate(4 4)" d="${paths[id]}" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  return '<link rel="icon" type="image/svg+xml" sizes="any" href="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '">'
}
function icon (id) {
  return '<svg class="tile-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[id] + '"/></svg>'
}
function navigation (pages, active) {
  const links = pages.map(([key,label]) => {
    const href = key === 'specs' ? '/' : '/?mode=' + key
    return '<a href="' + href + '" class="tile-' + key + '"' + (key === active ? ' aria-current="page"' : '') + '><span>' + icon(key) + '</span>' + label + '</a>'
  }).join('')
  return '<header class="app-header tile-header"><nav class="app-nav" aria-label="Main">' + links + '</nav><div class="header-actions"></div></header>'
}
function machine (b, market, esc) {
  const id = encodeURIComponent(b.id)
  const url = '/?mode=marketplace&amp;id=' + id
  const raw = String(b.title || b.id)
  const name = raw.replace(/^BUILD-[a-f0-9]+\s*[-–·]\s*/i,'').replace(/^HP-(.+)-\((\d+)\)$/i,(_,model,n) => 'HP ' + model.replace(/-/g,' ') + ' (' + n + ')') || raw
  const heading = '<span class="machine-icon">' + icon('builds') + '</span><span class="machine-name">' + esc(name) + '</span><span class="machine-id">' + esc(b.id) + '</span>'
  if (market) return '<li><a class="machine" href="' + url + '">' + heading + '<span class="machine-link">Open advert ' + icon('arrow') + '</span></a></li>'
  const note = /^https?:\/\//i.test(b.url || '') ? '<a href="' + esc(b.url) + '">' + heading + '</a>' : heading
  return '<article class="machine' + (b.current === false ? ' archived' : '') + '">' + note +
    '<div class="machine-actions"><a href="/?mode=builds&amp;edit=' + id + '">Edit build</a>' +
    (b.current === false ? '<span>Archived</span>' : '<a href="' + url + '">Open advert ' + icon('arrow') + '</a>') + '</div></article>'
}
module.exports = { navigation, machine, favicon }
