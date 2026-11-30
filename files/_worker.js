// Cloudflare Pages worker.
// Everything is served as normal static files, except athlete pages and race pages
// (/race/<season>-<match>, e.g. /race/6465-4: venue, date, winner and team winner; picture is the race photo,
// else the highest-placed runner with a portrait) and athlete pages
// (/athlete/<slug> and /women/athlete/<slug>). For those it serves the normal
// site but rewrites the page title and the link-preview (Open Graph) tags, so a
// link pasted into WhatsApp or social shows "<name> | Surrey League compendium",
// a line with their club GOAT rank,
// and the athlete's portrait (or the grey runner in their club vest).
// If anything goes wrong it falls back to the plain site, never an error page.

const SITE = 'https://slarchive.org';
const SITE_TITLE = 'Surrey League compendium';
const cache = {};

const slugOf = n => (n || '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
const clubFile = c => c.replace(/\//g, '').replace(/&/g, 'and');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

async function json(env, origin, path) {
  if (!cache[path]) {
    const r = await env.ASSETS.fetch(new Request(origin + path));
    if (!r.ok) throw new Error(path + ' ' + r.status);
    cache[path] = await r.json();
  }
  return cache[path];
}

// slug -> { name, club }: every runner in the race results (latest race wins for club), plus the athlete list
function athleteIndex(data, women) {
  const key = women ? 'idx-w' : 'idx-m';
  if (cache[key]) return cache[key];
  const idx = {};
  for (const a of data.athletes || []) if (a.name) idx[slugOf(a.name)] = { name: a.name, club: a.club };
  const races = (data.races || []).slice().sort((p, q) => (p.season || '').localeCompare(q.season || '') || (p.match || 0) - (q.match || 0));
  for (const r of races) for (const x of r.results || []) {
    const n = x.n || x.name, c = x.c || x.club;  // men's results use n/c, women's use name/club
    if (n && c && c !== 'GUEST' && c !== 'N/S') idx[slugOf(n)] = { name: n, club: c };
  }
  return (cache[key] = idx);
}

async function exists(env, origin, path) {
  const r = await env.ASSETS.fetch(new Request(origin + path, { method: 'HEAD' }));
  return r.ok;
}

async function athletePage(request, env, url, women, slug) {
  const origin = url.origin;
  const page = await env.ASSETS.fetch(new Request(origin + '/'));
  try {
    const data = await json(env, origin, women ? '/data-women.json' : '/data.json');
    const a = athleteIndex(data, women)[slug];
    if (!a) return page;
    const name = a.name.replace(/\s*\([^)]*\)$/, '');
    const club = a.club || '';
    const portraits = await json(env, origin, '/portraits/portraits.json');
    const p = portraits[name.toLowerCase()];
    let image = null;
    if (p && p.club === club) image = `/portraits/og/athletes/${p.file}.png`;
    else if (club && await exists(env, origin, `/portraits/og/clubs/${clubFile(club)}.png`)) image = `/portraits/og/clubs/${clubFile(club)}.png`;
    const title = `${name} | ${SITE_TITLE}`;
    let desc = `Surrey League cross country career of ${name}`;
    try {  // "…, the #3🐐 of Belgrave Harriers." from goat-ranks.json (built by tools/build_goat_ranks.py)
      const g = await json(env, origin, '/goat-ranks.json');
      const rank = (g[women ? 'women' : 'men'][slug] || {})[club];
      if (rank) desc += `, the #${rank}🐐 of ${g.clubs[club] || club}.`;
    } catch (e) {}
    const pageUrl = `${SITE}${women ? '/women' : ''}/athlete/${slug}`;
    const setContent = v => ({ element(el) { el.setAttribute('content', v); } });
    let rw = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(title); } })
      .on('meta[property="og:title"]', setContent(title))
      .on('meta[property="og:description"]', setContent(desc))
      .on('meta[name="description"]', setContent(desc))
      .on('meta[property="og:url"]', setContent(pageUrl));
    if (image) {
      rw = rw
        .on('meta[property="og:image"]', setContent(SITE + image))
        .on('meta[name="twitter:card"]', setContent('summary'))
        .on('head', { element(el) { el.append(`<meta property="og:image:width" content="600"><meta property="og:image:height" content="600"><meta property="og:image:alt" content="${esc('Illustration of ' + name)}">`, { html: true }); } });
    }
    const res = rw.transform(page);
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'public, max-age=300');
    return out;
  } catch (e) {
    return page;
  }
}

// ---- race pages: /race/<season>-<match> (e.g. /race/6465-4) and /women/race/... ----
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const seasonOf = c => { const y = parseInt(c.slice(0, 2), 10); return `${y >= 62 && y <= 99 ? '19' : '20'}${c.slice(0, 2)}/${c.slice(2, 4)}`; };
function longDate(d) {  // "11th October 2025" / "2011-10-08" / "10 October 1992" -> "11 October 2025"; null if there's no full date
  if (!d) return null;
  let m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${parseInt(m[3], 10)} ${MONTHS[parseInt(m[2], 10) - 1]} ${m[1]}`;
  m = String(d).match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m) { const mi = MONTHS.findIndex(x => x.toLowerCase().startsWith(m[2].toLowerCase().slice(0, 3))); if (mi >= 0) return `${parseInt(m[1], 10)} ${MONTHS[mi]} ${m[3]}`; }
  return null;
}
// the first photo for each race, read from RACE_PHOTOS in the site's own page so new photos need no extra step
async function racePhotos(env, origin) {
  if (cache.photos) return cache.photos;
  const r = await env.ASSETS.fetch(new Request(origin + '/'));
  const html = await r.text();
  const out = {};
  for (const m of html.matchAll(/'(w\|)?(\d{4}\/\d{2})\|(\d+)':\[\{src:'([^']+)'/g)) out[(m[1] ? 'w|' : '') + m[2] + '|' + m[3]] = m[4];
  return (cache.photos = out);
}

async function racePage(request, env, url, women, code, match, guide) {
  const origin = url.origin;
  const page = await env.ASSETS.fetch(new Request(origin + '/'));
  try {
    const data = await json(env, origin, women ? '/data-women.json' : '/data.json');
    const season = seasonOf(code);
    const race = (data.races || []).find(r => r.season === season && Number(r.match) === match);
    if (!race) return page;
    let clubs = {};
    try { clubs = (await json(env, origin, '/goat-ranks.json')).clubs || {}; } catch (e) {}
    const clubName = c => clubs[c] || null;  // unknown codes are left out rather than shown raw
    const venue = race.venue || 'Surrey League race';
    const when = longDate(race.date);
    const short = when ? when.replace(/ ([A-Z][a-z]{2})[a-z]+ /, ' $1 ') : `${season} match ${match}`;
    const W = women ? "women's " : '';
    const title = `${venue}, ${short}: ${guide ? W + 'form guide' : W + 'results'} | ${SITE_TITLE}`;
    const div = women ? "Women's Division 1" : 'Division 1';
    const bits = [`Surrey League ${div}, match ${match} of ${season}, at ${venue}${when ? ' on ' + when : ''}.`];
    const winner = (race.winner || '').split(' / ').map(n => n.trim()).filter(Boolean);
    const first = (race.results || []).find(x => Number(x.p ?? x.pos) === 1);  // the result line's club beats the race summary's
    const wClub = clubName((winner.length === 1 && first && (first.c || first.club)) || race.winnerClub);
    if (winner.length) bits.push(`Winner: ${winner.join(' and ')}${wClub ? ' (' + wClub + ')' : ''}.`);
    if (race.teamWinner) bits.push(`Team winners: ${clubName(race.teamWinner) || race.teamWinner}.`);
    if (race.finishers) bits.push(`${race.finishers} finishers.`);  // only the true field size, not the length of a partial results list
    const desc = bits.join(' ');
    // picture: the race photo if there is one, else the highest-placed runner with a portrait, else the winner's club vest
    let image = null, w = 600, h = 600, alt = '', large = false;
    try {
      const ph = (await racePhotos(env, origin))[(women ? 'w|' : '') + season + '|' + match];
      if (ph) { image = '/' + ph.replace(/^\//, ''); large = true; alt = `${venue}, ${short}`; w = h = 0; }
    } catch (e) {}
    if (!image) {
      try {
        const tops = await json(env, origin, '/portraits/race-tops.json');
        const f = tops[(women ? 'w/' : 'm/') + code + '-' + match];
        if (f) { image = `/portraits/og/athletes/${f}.png`; alt = 'Runner illustration'; }
      } catch (e) {}
    }
    if (!image && race.winnerClub && await exists(env, origin, `/portraits/og/clubs/${clubFile(race.winnerClub)}.png`)) { image = `/portraits/og/clubs/${clubFile(race.winnerClub)}.png`; alt = (clubName(race.winnerClub) || 'Club') + ' vest'; }
    const pageUrl = `${SITE}${women ? '/women' : ''}/race/${code}-${match}${guide ? '/form-guide' : ''}`;
    const setContent = v => ({ element(el) { el.setAttribute('content', v); } });
    let rw = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(title); } })
      .on('meta[property="og:title"]', setContent(title))
      .on('meta[property="og:description"]', setContent(desc))
      .on('meta[name="description"]', setContent(desc))
      .on('meta[property="og:url"]', setContent(pageUrl));
    if (image) {
      const extra = (w ? `<meta property="og:image:width" content="${w}"><meta property="og:image:height" content="${h}">` : '') + `<meta property="og:image:alt" content="${esc(alt)}">`;
      rw = rw
        .on('meta[property="og:image"]', setContent(SITE + image))
        .on('meta[name="twitter:card"]', setContent(large ? 'summary_large_image' : 'summary'))
        .on('head', { element(el) { el.append(extra, { html: true }); } });
    }
    const res = rw.transform(page);
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'public, max-age=300');
    return out;
  } catch (e) {
    return page;
  }
}

// ---- embed feed: /embed/race/<season>-<match>.json?club=BEL (and /embed/women/race/...) ----
// Plain JSON for the results panels on club websites (first user: belgraveharriers.com news articles).
// One club's finishers in one race, that race's A and B team results, and the league tables after it.
// Open to any website (CORS *). Club pages copy the panel as text and only use this to refresh it.
function isoDate(d) {  // "11th October 2025" / "2025-10-11" -> "2025-10-11"; null if no full date
  const l = longDate(d);
  if (!l) return null;
  const [day, mon, yr] = l.split(' ');
  return `${yr}-${String(MONTHS.indexOf(mon) + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
function ranked(rows, key) {  // sort low to high (stable), equal scores share a position
  const out = rows.filter(r => num(r[key]) != null).sort((a, b) => a[key] - b[key]);
  out.forEach((r, i) => { r.pos = i && out[i - 1][key] === r[key] ? out[i - 1].pos : i + 1; });
  return out;
}

async function embedFeed(env, url, women, code, match, club) {
  const origin = url.origin;
  const data = await json(env, origin, women ? '/data-women.json' : '/data.json');
  const season = seasonOf(code);
  const race = (data.races || []).find(r => r.season === season && Number(r.match) === match);
  if (!race) return null;
  let clubs = {};
  try { clubs = (await json(env, origin, '/goat-ranks.json')).clubs || {}; } catch (e) {}
  const nameOf = c => clubs[c] || c;
  const sd = (data.seasonsData || {})[season] || {};
  const mk = 'm' + match;

  // this club's finishers, in finishing order, with their team and scoring points
  const runners = [];
  for (const x of race.results || []) {
    if ((x.c || x.club) !== club) continue;
    const pos = num(x.p ?? x.pos);
    const a = num(x.s ?? x.pts), b = num(x.b_s ?? x.b ?? x.b_pts);
    const ns = !!(x.x ?? x.ns ?? x.nonScorer);
    const team = ns ? null : b != null ? 'B' : a != null ? 'A' : null;
    runners.push({ pos, name: String(x.n || x.name || ''), time: x.t || x.time ? String(x.t || x.time) : null,
      team, pts: team === 'A' ? a : team === 'B' ? b : null, ns, sc: !!(x.sc || x.secondClaim) });
  }
  runners.sort((p, q) => (p.pos ?? 1e9) - (q.pos ?? 1e9));

  // team results on the day: the race's own scores, else the season table's column for this match
  const teamsA = ranked((race.teamScores && race.teamScores.length ? race.teamScores.map(t => ({ club: t.club, score: num(t.score) }))
    : (sd.standings || []).map(t => ({ club: t.club, score: num(t[mk]) }))), 'score');
  const teamsB = ranked((sd.bStandings || []).map(t => ({ club: t.club, score: num(t[mk]) })), 'score');

  // league tables after this match: running totals of each club's match scores so far
  const upTo = rows => ranked(rows.filter(t => num(t[mk]) != null).map(t => {
    let total = 0;
    for (let i = 1; i <= match; i++) total += num(t['m' + i]) || 0;
    return { club: t.club, total: Math.round(total * 10) / 10 };
  }), 'total');
  const tableA = upTo(sd.standings || []), tableB = upTo(sd.bStandings || []);

  const named = rows => rows.map(r => ({ pos: r.pos, club: r.club, name: nameOf(r.club), ...(r.score != null ? { score: r.score } : { total: r.total }) }));
  return {
    v: 1, women, code: `${code}-${match}`, season, match,
    venue: race.venue || null, date: isoDate(race.date), finishers: num(race.finishers),
    club, clubName: nameOf(club),
    runners, teamsA: named(teamsA), teamsB: named(teamsB), tableA: named(tableA), tableB: named(tableB),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const em = url.pathname.match(/^\/embed\/(women\/)?race\/(\d{4})-(\d+)\.json$/i);
    if (em) {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'X-Content-Type-Options': 'nosniff' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      const club = (url.searchParams.get('club') || '').toUpperCase();
      let body = null;
      try { if (/^[A-Z0-9&\/]{2,5}$/.test(club)) body = await embedFeed(env, url, !!em[1], em[2], parseInt(em[3], 10), club); } catch (e) {}
      return new Response(JSON.stringify(body || { error: 'not found' }), {
        status: body ? 200 : 404,
        headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': body ? 'public, max-age=300' : 'no-store' },
      });
    }
    // Apple's check that the Surrey League Compendium app may open slarchive.org links (universal links).
    // Every page opens in the app except files (anything with a dot, e.g. .json/.jpg/.html) and the site's own services.
    if (url.pathname === '/.well-known/apple-app-site-association' || url.pathname === '/apple-app-site-association') {
      const aasa = { applinks: { details: [{ appIDs: ['TR7WKKL578.org.slarchive.app'], components: [
        { '/': '/*.*', exclude: true }, { '/': '/count/*', exclude: true }, { '/': '/api/*', exclude: true },
        { '/': '/app/*', exclude: true }, { '/': '/fonts/*', exclude: true }, { '/': '/portraits/*', exclude: true },
        { '/': '/photos/*', exclude: true }, { '/': '/*' } ] }] } };
      return new Response(JSON.stringify(aasa), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } });
    }
    // poster download counter (see countSave in index.html): the address itself is what gets counted, so reply with nothing
    if (url.pathname.startsWith('/count/')) return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    const m = url.pathname.match(/^\/(women\/)?athlete\/([^\/]+)\/?$/i);
    if (m && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        return await athletePage(request, env, url, !!m[1], slugOf(decodeURIComponent(m[2])).replace(/-poster$/, ''));  // /athlete/<slug>-poster is the opened sticker: same preview
      } catch (e) {
        return env.ASSETS.fetch(new Request(url.origin + '/'));
      }
    }
    const rm = url.pathname.match(/^\/(women\/)?race\/(\d{4})-(\d+)(\/form-guide|\/compare)?\/?$/i);
    if (rm && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        return await racePage(request, env, url, !!rm[1], rm[2], parseInt(rm[3], 10), /form-guide/i.test(rm[4]||''));
      } catch (e) {
        return env.ASSETS.fetch(new Request(url.origin + '/'));
      }
    }
    // the animated charts (/chart/<name>): the normal site, which opens the chart, with the chart's own title and link preview
    const cm = url.pathname.match(/^\/chart\/([a-z-]+)\/?$/i);
    const CHARTS = {
      'men-titles': ['Men\u2019s league titles', 'Every Surrey League men\u2019s Division 1 title since 1962, club by club, as an animated chart.'],
      'women-titles': ['Women\u2019s league titles', 'Every Surrey League women\u2019s Division 1 title since 1979, club by club, as an animated chart.'],
      'combined-titles': ['Combined league titles', 'Every Surrey League Division 1 title, men\u2019s and women\u2019s, club by club, as an animated chart.'],
      'men-race-winners': ['Men\u2019s race winners', 'The all-time Surrey League men\u2019s race winners, race by race since 1962, as an animated chart.'],
      'women-race-winners': ['Women\u2019s race winners', 'The all-time Surrey League women\u2019s race winners, race by race since 1979, as an animated chart.'],
    };
    if (cm && CHARTS[cm[1].toLowerCase()] && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        const slug = cm[1].toLowerCase();
        const page = await env.ASSETS.fetch(new Request(url.origin + '/'));
        const title = `${CHARTS[slug][0]} | ${SITE_TITLE}`;
        const desc = CHARTS[slug][1];
        const setContent = v => ({ element(el) { el.setAttribute('content', v); } });
        const res = new HTMLRewriter()
          .on('title', { element(el) { el.setInnerContent(title); } })
          .on('meta[property="og:title"]', setContent(title))
          .on('meta[property="og:description"]', setContent(desc))
          .on('meta[name="description"]', setContent(desc))
          .on('meta[property="og:url"]', setContent(SITE + '/chart/' + slug))
          .transform(page);
        const out = new Response(res.body, res);
        out.headers.set('Cache-Control', 'public, max-age=300');
        return out;
      } catch (e) {
        return env.ASSETS.fetch(new Request(url.origin + '/'));
      }
    }
    if (/^\/analysis\/?$/i.test(url.pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
      // the field depth analysis page: the normal site, with its own title and link preview
      try {
        const page = await env.ASSETS.fetch(new Request(url.origin + '/'));
        const title = `How deep was the field? | ${SITE_TITLE}`;
        const desc = 'Every Surrey League Division 1 race since 2016/17, men and women, ranked by how many finishers were in the UK 5K rankings or under a 5K form time.';
        const setContent = v => ({ element(el) { el.setAttribute('content', v); } });
        const res = new HTMLRewriter()
          .on('title', { element(el) { el.setInnerContent(title); } })
          .on('meta[property="og:title"]', setContent(title))
          .on('meta[property="og:description"]', setContent(desc))
          .on('meta[name="description"]', setContent(desc))
          .on('meta[property="og:url"]', setContent(SITE + '/analysis'))
          .transform(page);
        const out = new Response(res.body, res);
        out.headers.set('Cache-Control', 'public, max-age=300');
        return out;
      } catch (e) {
        return env.ASSETS.fetch(new Request(url.origin + '/'));
      }
    }
    return env.ASSETS.fetch(request);
  }
};
