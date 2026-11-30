// 1. PAGRINDINIS („Šiandien"): data, kompaktiška lygio eilutė ir šiandienos užduotys.
window.LU = window.LU || {};
LU.screens = LU.screens || {};

LU.screens.home = (() => {
  const { icon, esc, fmt, ring, avatar, dayLabel } = LU.ui;
  const S = LU.store;

  /** hex -> rgba() su nurodytu permatomumu. */
  function rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  /** Kompaktiška lygio eilutė: titulo ženklas, titulas, lygis ir plona XP juosta titulo spalva. */
  function levelStrip(st) {
    const li = st.levelInfo;
    const T = LU.config.TITLES;
    const c = li.title.color || '#E8E1D5';
    return `
    <div class="flex items-center gap-3.5">
      <span class="grid place-items-center w-10 h-10 rounded-xl shrink-0" style="background:${rgba(c, 0.1)};color:${c}">${LU.emblem(T.indexOf(li.title), 'w-7 h-7')}</span>
      <div class="flex-1 min-w-0">
        <div class="flex items-baseline justify-between gap-3 text-sm">
          <span class="truncate"><span class="font-semibold">${esc(li.title.name)}</span><span class="text-muted"> · Lygis ${li.level}</span></span>
          <span class="shrink-0 text-muted tabular-nums">${li.max ? `${fmt(li.xp)} XP` : `${fmt(li.into)} / ${fmt(li.need)} XP`}</span>
        </div>
        <div class="mt-2 h-1 rounded-full bg-white/[0.07] overflow-hidden"><i class="block h-full rounded-full transition-[width] duration-700" style="width:${li.pct}%;background:${c}"></i></div>
      </div>
    </div>`;
  }

  /** „Svarbi" žvaigždutė: tuščia, pažymėjus – auksinė. Atlikimui ir XP įtakos neturi. */
  function star(on) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" class="w-[18px] h-[18px]" aria-hidden="true">${LU.ICONS.star}</svg>`;
  }

  /** Profilio kortelė (avataras su lygio žiedu, vardas, lygis) – Meniu viršuje. */
  function profileCard() {
    const p = S.state.profile;
    const li = S.levelInfo();
    return `
      <a href="#/profilis" class="card-gold flex items-center gap-5 p-5 sm:p-6 group">
        <span class="relative w-[92px] h-[92px] shrink-0">
          ${ring(li.pct, 92, 5)}
          <span class="absolute inset-[9px]">${avatar(p, 'w-full h-full text-2xl')}</span>
        </span>
        <span class="flex-1 min-w-0">
          <span class="block text-2xl font-extrabold truncate">${esc(p.name)}</span>
          <span class="block text-gold font-bold mt-0.5">Lygis ${li.level}</span>
          <span class="block text-muted text-sm mt-1">Peržiūrėti profilį</span>
        </span>
        <span class="text-gold group-hover:translate-x-1 transition">${icon('chevron-right', 'w-6 h-6')}</span>
      </a>`;
  }

  function missionRow(d) {
    const t = d.task;
    const just = LU.app.justToggled === t.id;
    // Visa eilutė pažymi atlikimą; žvaigždutė (atskiras mygtukas) – tik „svarbi"
    return `
    <li>
      <div role="button" tabindex="0" data-action="toggle" data-id="${t.id}" class="mission ${d.done ? 'done' : ''} ${just ? 'just' : ''} group cursor-pointer flex items-center gap-3.5 py-3.5 text-left" aria-pressed="${d.done}">
        <span class="chk w-[22px] h-[22px] rounded-full grid place-items-center shrink-0 ${d.done ? 'bg-gold text-black' : 'border-[1.5px] border-white/30 group-hover:border-white/60'}">${d.done ? icon('check', 'w-3.5 h-3.5', 3) : ''}</span>
        <span class="flex-1 min-w-0">
          <span class="m-title block text-[15px] leading-snug">${esc(t.title)}${t.note ? ` – ${esc(t.note)}` : ''}</span>
          ${d.carried ? `<span class="block text-xs text-muted mt-0.5">Perkelta iš ${dayLabel(t.date).toLowerCase()}</span>` : ''}
        </span>
        <button data-action="star" data-id="${t.id}" class="shrink-0 -m-1.5 p-1.5 rounded-lg transition ${t.important ? 'text-gold' : 'text-white/20 hover:text-white/50'}" aria-pressed="${!!t.important}" aria-label="${t.important ? 'Nebežymėti kaip svarbios' : 'Pažymėti kaip svarbią'}">${star(t.important)}</button>
      </div>
    </li>`;
  }

  function missions() {
    // Dienos pažanga ir premija skaičiuojamos iš visko (užduotys + šiandienos įpročiai),
    // bet sąraše rodomos tik vienkartinės užduotys – įpročiai žymimi „Įpročiai" lentelėje.
    const all = S.requiredDue();
    // svarbios (su žvaigždute) – viršuje, kitaip išlaikoma įprasta tvarka
    const due = all.filter((d) => d.task.type === 'once').sort((a, b) => !!b.task.important - !!a.task.important);
    const allDone = all.length && all.every((d) => d.done);
    // atliktos užduotys iš sąrašo dingsta
    const open = due.filter((d) => !d.done);
    const finished = due.filter((d) => d.done);
    return `
    <section class="mt-10">
      <div class="flex items-baseline justify-between">
        <h2 class="text-[15px] font-semibold">Užduotys</h2>
        ${due.length ? `<span class="text-sm text-muted tabular-nums">${finished.length} / ${due.length}</span>` : ''}
      </div>
      <ul class="mt-2 divide-y divide-line border-t border-line">
        ${open.map(missionRow).join('')}
        <li>
          <button data-action="add-task" data-type="once" data-lock="1" class="w-full flex items-center gap-3.5 py-3.5 text-left text-muted hover:text-white transition">
            <span class="w-[22px] h-[22px] grid place-items-center shrink-0">${icon('plus', 'w-[18px] h-[18px]')}</span>
            <span class="text-[15px]">Nauja užduotis</span>
          </button>
        </li>
      </ul>
      ${!open.length ? `<p class="mt-5 text-sm text-muted flex items-center gap-2">${finished.length ? `${icon('circle-check', 'w-4 h-4')} Visos šiandienos užduotys atliktos.` : 'Šiandien užduočių nėra.'}</p>` : ''}
      ${allDone ? `<p class="mt-2 text-sm text-gold">Dienos premija gauta · +${LU.config.ALL_DONE_BONUS} XP</p>` : ''}
    </section>`;
  }

  function render() {
    return `
    <div class="max-w-2xl mx-auto sm:pt-4">
      <header class="mb-8">
        <p class="text-sm text-muted first-letter:uppercase">${esc(LU.ui.longDate(S.util.parseKey(S.util.today())))}</p>
        <h1 class="mt-1 text-[30px] sm:text-[36px] font-semibold tracking-tight leading-tight">Šiandien</h1>
      </header>
      ${levelStrip(S.stats())}
      ${missions()}
    </div>`;
  }

  LU.actions.star = (el) => {
    const res = S.toggleImportant(el.dataset.id);
    if (!res) return;
    LU.sound.play('star');
    LU.ui.toast(res.important ? 'Pažymėta kaip svarbi' : 'Nebežymima kaip svarbi', { icon: 'star', ms: 1600 });
    LU.app.afterChange(res);
  };


  return { render, profileCard };
})();
