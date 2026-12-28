'use strict'
// Linux reports MemTotal and MemAvailable in KiB. pf_sensors converts both to MiB.
function memory(t){
  const s=t?.system
  const rounded=n=>Number.isFinite(n)?Number(n.toFixed(2)):null
  const gib=n=>rounded(n/1024)
  const peak=s?.used?.high
  const low=s?.available?.low
  const capacity=Number.isFinite(peak)&&Number.isFinite(low)?gib(peak+low):rounded(t?.hardware?.ram)
  return {totalGiB:capacity,peakUsedGiB:gib(peak),meanUsedGiB:gib(s?.used?.mean),
    minAvailableGiB:gib(low),peakSwapMiB:rounded(s?.swap?.high)}
}
function summary(t){
  const m=memory(t)
  const f=v=>v==null?'—':v.toFixed(2)
  if(m.peakUsedGiB===null&&m.totalGiB===null)return 'System RAM unavailable'
  return 'System RAM · '+f(m.peakUsedGiB)+' / '+f(m.totalGiB)+' GiB peak / total · '+f(m.minAvailableGiB)+' GiB min available · '+(m.peakSwapMiB??'—')+' MiB peak swap'
}
module.exports={memory,summary}
