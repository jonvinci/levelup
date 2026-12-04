// =====================================================================
//  Būsena ir žaidimo logika (XP, lygiai, serijos, pasiekimai, draugai).
// =====================================================================
window.LU = window.LU || {};

/*
  DUOMENŲ MODELIS (vienas dokumentas IndexedDB'e, raktas "state"):
  {
    version: 1,
    profile: { id, name, avatar (dataURL|null), goal, tags: [], createdAt },
    tasks: [{ id, title, note, icon, xp, type: 'habit'|'once',
              days: [1..7],            // įpročiui: savaitės dienos (1 = pirmadienis)
              date: 'YYYY-MM-DD',      // vienkartinei: kuriai dienai skirta
              doneDate: 'YYYY-MM-DD'|null, // vienkartinei: kada atlikta
              createdKey, createdAt, order,
              priority: 'A'|'B'|'C'|'D'|null, prioRank, important (= A) }],
    completions: { 'YYYY-MM-DD': { [taskId]: { at: ISO, xp } } },
    xpLog: [{ id, at: ISO, date, amount, kind: 'task'|'bonus', taskId?, label, icon? }],
    activeDays: ['YYYY-MM-DD'],        // dienos, kai app'as buvo atidarytas
    achievements: { [id]: ISO },       // atrakinti pasiekimai
    maxLevel: number,                  // aukščiausias pasiektas lygis (kad šventė nesikartotų)
    friends: [{ id, name, xp, level, streak, best, tasks, updatedAt, addedAt }],
    notifications: [{ id, at, icon, title, text, read }],
    lastSeen: 'YYYY-MM-DD',
    events: [{ id, title, date: 'YYYY-MM-DD', allDay, start: 'HH:MM', end: 'HH:MM', color, location, note,
               repeat: 'none'|'daily'|'weekdays'|'weekly'|'monthly'|'yearly', exdates: ['YYYY-MM-DD'], createdAt }]
  }
*/

LU.store = (() => {
  const C = LU.config;
  let state = null;
  const subs = new Set();

  // ---------- pagalbinės ----------
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dateKey(d); };
  const weekday = (k) => ((parseKey(k).getDay() + 6) % 7) + 1;
  /** „Šiandiena" programėlės prasme: nauja diena prasideda C.DAY_RESET (pvz. 23:59) vietos laiku. */
  function today() {
    const [h, m] = String(C.DAY_RESET || '00:00').split(':').map(Number);
    const resetMin = (h * 60 + m) % 1440;
    if (!resetMin) return dateKey();
    // pastumiam laiką į priekį tiek, kiek trūksta iki vidurnakčio, kad nuo reset laiko jau būtų kita data
    return dateKey(new Date(Date.now() + (1440 - resetMin) * 60000));
  }

  function emptyState() {
    return {
      version: 1, profile: null, tasks: [], completions: {}, xpLog: [], activeDays: [],
      achievements: {}, maxLevel: 1, friends: [], notifications: [], lastSeen: null,
      settings: { sound: true }, events: [],
    };
  }

  // ---------- saugojimas ----------
  async function load() {
    const saved = await LU.db.load();
    state = Object.assign(emptyState(), saved || {});
    // visos užduotys ir įpročiai duoda vienodai XP (C.TASK_XP)
    state.tasks.forEach((t) => { t.xp = C.TASK_XP; });
    state.settings = Object.assign({ sound: true }, state.settings);
    if (!Array.isArray(state.events)) state.events = [];
    normalizePriorities();
    ensureAutoHabit();
    return state;
  }
  /** Įrašo iš karto (be uždelsimo), kad nieko neprarastume telefonui uždarius programėlę. */
  function save() {
    return state ? LU.db.save(state) : Promise.resolve();
  }
  const flush = save;
  function commit() {
    save();
    subs.forEach((fn) => fn());
  }
  const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

  // ---------- profilis ----------
  function createProfile(name) {
    state.profile = { id: uid(), name: name.trim(), avatar: null, goal: '', tags: [], createdAt: new Date().toISOString() };
    if (!state.tasks.length) seedTasks();
    ensureAutoHabit();
    touchDay();
    commit();
  }
  function updateProfile(patch) {
    Object.assign(state.profile, patch);
    commit();
  }
  function seedTasks() {
    C.SEED_TASKS.forEach((t) => addTask({ ...t, type: 'habit', days: [1, 2, 3, 4, 5, 6, 7] }, true));
  }

  // ---------- dienos ----------
  /** Pažymi šiandieną kaip aktyvią. Grąžina true, jei diena pasikeitė nuo paskutinio karto. */
  function touchDay() {
    const t = today();
    const changed = state.lastSeen !== t;
    if (!state.activeDays.includes(t)) state.activeDays.push(t);
    state.lastSeen = t;
    if (changed) save();
    return changed;
  }

  // ---------- užduotys ----------
  function isDue(task, date) {
    if (task.type === 'habit') {
      return task.days.includes(weekday(date)) && (!task.createdKey || task.createdKey <= date);
    }
    // vienkartinė: jei atlikta – rodoma tik tą dieną, kai atlikta; neatlikta persikelia į šiandieną
    if (task.doneDate) return task.doneDate === date;
    return task.date === date || (date === today() && task.date < date);
  }

  /** Šiandienos (ar kitos dienos) misijos su atlikimo informacija. */
  function dueTasks(date = today()) {
    const day = state.completions[date] || {};
    return state.tasks
      .filter((t) => isDue(t, date))
      .sort((a, b) => a.order - b.order)
      .map((t) => ({
        task: t,
        done: !!day[t.id],
        doneAt: day[t.id] ? day[t.id].at : null,
        carried: t.type === 'once' && !t.doneDate && t.date < date,
      }));
  }

  function addTask(data, silent) {
    const order = state.tasks.reduce((m, t) => Math.max(m, t.order), 0) + 1;
    const task = {
      id: uid(), title: data.title.trim(), note: (data.note || '').trim(), icon: data.icon || 'circle-check',
      xp: C.TASK_XP, type: data.type === 'once' ? 'once' : 'habit',
      days: data.type === 'once' ? [] : (data.days && data.days.length ? data.days : [1, 2, 3, 4, 5, 6, 7]),
      date: data.type === 'once' ? (data.date || today()) : null, doneDate: null,
      createdKey: today(), createdAt: new Date().toISOString(), order,
      important: false, priority: null, prioRank: null,
    };
    state.tasks.push(task);
    if (task.type === 'once') applyPriority(task, data.priority || (data.important ? 'A' : null));
    if (!silent) { syncBonus(today()); commit(); }
    return task;
  }

  function updateTask(id, data) {
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    t.title = data.title.trim();
    t.note = (data.note || '').trim();
    t.icon = data.icon;
    t.type = data.type === 'once' ? 'once' : 'habit';
    t.days = t.type === 'habit' ? (data.days && data.days.length ? data.days : [1, 2, 3, 4, 5, 6, 7]) : [];
    t.date = t.type === 'once' ? (data.date || t.date || today()) : null;
    if (t.type === 'habit') t.doneDate = null;
    t.xp = C.TASK_XP;
    if (t.type === 'once' && 'priority' in data && (data.priority || null) !== (t.priority || null)) applyPriority(t, data.priority);
    syncBonus(today());
    commit();
  }

  /** Ištrina užduotį. Jau uždirbtas XP ir istorija lieka. */
  function deleteTask(id) {
    state.tasks = state.tasks.filter((t) => t.id !== id);
    syncBonus(today());
    commit();
  }

  /**
   * Pažymi / atšaukia šiandienos užduotį.
   * Grąžina { done, xp, bonus, levelUp, achievements }.
   */
  // ---------- atlikimo pagalbinės ----------
  function markDone(task, date) {
    const day = (state.completions[date] = state.completions[date] || {});
    const at = new Date().toISOString();
    day[task.id] = { at, xp: C.TASK_XP };
    state.xpLog.push({ id: uid(), at, date, amount: C.TASK_XP, kind: 'task', taskId: task.id, label: task.title, icon: task.icon });
    if (task.type === 'once') task.doneDate = date;
  }
  function markUndone(task, date) {
    const day = state.completions[date];
    if (!day || !day[task.id]) return;
    delete day[task.id];
    if (!Object.keys(day).length) delete state.completions[date];
    state.xpLog = state.xpLog.filter((l) => !(l.kind === 'task' && l.taskId === task.id && l.date === date));
    if (task.type === 'once') task.doneDate = null;
  }

  // ---------- automatinis įprotis „Įvykdyti svarbias užduotis" ----------
  const isAutoHabit = (t) => t.type === 'habit' && t.auto === 'important';
  const AUTO_HABIT_TITLE = 'Įvykdyti svarb. užduotis';

  /**
   * Vieną kartą sukuria (arba pažymi esamą) įprotį, kuris pasižymi automatiškai,
   * kai šiandien atliktos visos A prioriteto užduotys. Ištrintas nebeatkuriamas.
   */
  function ensureAutoHabit() {
    if (state.autoHabitInit || !state.profile) return;
    if (!state.tasks.some(isAutoHabit)) {
      const existing = state.tasks.find((t) => t.type === 'habit' && /svarb/i.test(t.title));
      if (existing) existing.auto = 'important';
      else {
        const t = addTask({ title: AUTO_HABIT_TITLE, icon: 'star', type: 'habit', days: [1, 2, 3, 4, 5, 6, 7] }, true);
        t.auto = 'important';
      }
    }
    state.autoHabitInit = true;
  }

  /** Pažymi / atšaukia automatinį įprotį pagal svarbias šiandienos misijas. Grąžina +1 / -1 / 0. */
  function syncAutoHabit(date) {
    const habit = state.tasks.find(isAutoHabit);
    if (!habit || !isDue(habit, date)) return 0;
    const important = dueTasks(date).filter((d) => d.task.type === 'once' && d.task.important);
    const shouldBeDone = important.length > 0 && important.every((d) => d.done);
    const isDone = !!(state.completions[date] && state.completions[date][habit.id]);
    if (shouldBeDone && !isDone) { markDone(habit, date); return 1; }
    if (!shouldBeDone && isDone) { markUndone(habit, date); return -1; }
    return 0;
  }

  /** Bendra pabaiga po pakeitimo: automatinis įprotis, premija, lygis, pasiekimai. */
  function finishChange(res, date, before) {
    res.auto = syncAutoHabit(date);
    res.bonus = syncBonus(date);
    touchDay();
    const after = levelInfo().level;
    if (after > before && after > state.maxLevel) {
      state.maxLevel = after;
      res.levelUp = after;
      notify('trophy', `Pasiekei ${after} lygį!`, `Tavo titulas: ${titleFor(after).name}.`);
    }
    res.achievements = checkAchievements();
    commit();
    return res;
  }

  /**
   * Pažymi / atšaukia šiandienos užduotį.
   * Grąžina { done, xp, bonus, auto, levelUp, achievements } arba { blocked } automatiniam įpročiui.
   */
  function toggleTask(id) {
    const date = today();
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (isAutoHabit(task)) return { blocked: true, task };
    const before = levelInfo().level;
    const res = { done: false, xp: 0, bonus: 0, auto: 0, levelUp: null, achievements: [] };
    const day = state.completions[date] || {};
    if (day[id]) {
      res.xp = -day[id].xp;
      markUndone(task, date);
    } else {
      markDone(task, date);
      res.done = true;
      res.xp = C.TASK_XP;
    }
    return finishChange(res, date, before);
  }

  /**
   * Įpročių lentelė: pažymi / atšaukia įprotį bet kurią praėjusią (ar šiandienos) dieną.
   * Ateities ir nesuplanuotų dienų žymėti negalima; automatinis įprotis – tik automatiškai.
   */
  function toggleHabitDay(id, date) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task || task.type !== 'habit') return null;
    if (isAutoHabit(task)) return { blocked: true, task };
    if (date > today() || !task.days.includes(weekday(date))) return null;
    if (task.createdKey && date < task.createdKey) task.createdKey = date; // pildant praeitį – įprotis „egzistavo" ir tada
    const before = levelInfo().level;
    const res = { done: false, xp: 0, bonus: 0, auto: 0, levelUp: null, achievements: [] };
    const day = state.completions[date] || {};
    if (day[id]) {
      res.xp = -day[id].xp;
      markUndone(task, date);
    } else {
      markDone(task, date);
      res.done = true;
      res.xp = C.TASK_XP;
    }
    return finishChange(res, date, before);
  }

  // ---------- prioritetai A–D (A1, A2 … jei tą dieną kelios tos pačios raidės) ----------
  // A – svarbiausios: jos laikomos „svarbiomis" (automatinis įprotis ir serija).
  const PRIOS = ['A', 'B', 'C', 'D'];
  const prioIdx = (t) => (t.priority ? PRIOS.indexOf(t.priority) : PRIOS.length);
  /** Diena, kuriai užduotis priklauso sąraše: atlikta – atlikimo diena, vėluojanti – šiandiena. */
  const prioDay = (t) => t.doneDate || (!t.date || t.date < today() ? today() : t.date);
  /** Tos dienos užduotys su ta pačia raide, eilės tvarka. */
  function prioGroup(letter, date, exceptId) {
    return state.tasks
      .filter((x) => x.type === 'once' && x.priority === letter && x.id !== exceptId && prioDay(x) === date)
      .sort((a, b) => (a.prioRank || 0) - (b.prioRank || 0) || a.order - b.order);
  }
  /** Rikiavimas: A1, A2 … B … D, tada be prioriteto. */
  const prioCompare = (a, b) => prioIdx(a) - prioIdx(b) || (a.prioRank || 0) - (b.prioRank || 0) || a.order - b.order;
  /** Etiketė: „A", o jei tą dieną kelios A – „A1", „A2"… */
  function prioLabel(t) {
    if (!t.priority) return '';
    const g = prioGroup(t.priority, prioDay(t));
    return g.length < 2 ? t.priority : `${t.priority}${g.findIndex((x) => x.id === t.id) + 1}`;
  }
  /** Tos pačios dienos tos pačios raidės užduotys (įskaitant pačią), eilės tvarka. */
  const prioSiblings = (t) => (t.priority ? prioGroup(t.priority, prioDay(t)) : []);
  /** Nustato raidę ir vietą (1 = pirma) tarp tos dienos tos pačios raidės užduočių. */
  function applyPriority(t, letter, pos) {
    const L = PRIOS.includes(letter) ? letter : null;
    t.priority = L;
    t.important = L === 'A';
    if (!L) { t.prioRank = null; return; }
    const g = prioGroup(L, prioDay(t), t.id);
    const at = Math.max(0, Math.min(g.length, (pos || g.length + 1) - 1));
    g.splice(at, 0, t);
    g.forEach((x, i) => { x.prioRank = i + 1; });
  }
  function setPriority(id, letter, pos) {
    const t = state.tasks.find((x) => x.id === id);
    if (!t || t.type !== 'once') return null;
    const before = levelInfo().level;
    applyPriority(t, letter, pos);
    return finishChange({ priority: t.priority, xp: 0, bonus: 0, auto: 0, levelUp: null, achievements: [] }, today(), before);
  }
  /** Seni duomenys (žvaigždutė) → A prioritetas; „svarbi" visada = A. */
  function normalizePriorities() {
    state.tasks.forEach((t) => {
      if (t.type !== 'once') return;
      if (t.priority === undefined) t.priority = t.important ? 'A' : null;
      if (!PRIOS.includes(t.priority)) t.priority = null;
      if (t.priority && t.prioRank == null) t.prioRank = t.order;
      t.important = t.priority === 'A';
    });
  }

  /**
   * Dienos misijos, kurias reikia atlikti premijai gauti.
   * Automatinis „svarbių užduočių" įprotis privalomas tik tą dieną, kai yra svarbių užduočių.
   */
  function requiredDue(date = today()) {
    const all = dueTasks(date);
    const hasImportant = all.some((d) => d.task.type === 'once' && d.task.important);
    return all.filter((d) => hasImportant || !isAutoHabit(d.task));
  }

  /** Užtikrina, kad „visos misijos atliktos" premija atitiktų dabartinę būseną. Grąžina XP pokytį. */
  function syncBonus(date) {
    syncAutoHabit(date);
    const due = requiredDue(date);
    const allDone = due.length > 0 && due.every((d) => d.done);
    const idx = state.xpLog.findIndex((l) => l.kind === 'bonus' && l.date === date);
    if (allDone && idx === -1) {
      state.xpLog.push({ id: uid(), at: new Date().toISOString(), date, amount: C.ALL_DONE_BONUS, kind: 'bonus', label: 'Visos dienos misijos atliktos', icon: 'sparkles' });
      return C.ALL_DONE_BONUS;
    }
    if (!allDone && idx !== -1) {
      const amount = state.xpLog[idx].amount;
      state.xpLog.splice(idx, 1);
      return -amount;
    }
    return 0;
  }

  // ---------- XP ir lygiai ----------
  const totalXp = () => state.xpLog.reduce((s, l) => s + l.amount, 0);

  function titleFor(level) {
    return C.TITLES.find((t) => level >= t.from && level <= t.to) || C.TITLES[C.TITLES.length - 1];
  }
  const levelIcon = (level) => C.LEVEL_ICONS[(level - 1) % C.LEVEL_ICONS.length];

  /** Kiek iš viso XP reikia, kad pasiektum `level` lygį. */
  function levelStartXp(level) {
    let xp = 0;
    for (let n = 1; n < level; n++) xp += C.xpToNext(n);
    return xp;
  }

  function levelInfo(xp = totalXp()) {
    let level = 1;
    let start = 0;
    while (level < C.MAX_LEVEL && xp >= start + C.xpToNext(level)) {
      start += C.xpToNext(level);
      level++;
    }
    const max = level >= C.MAX_LEVEL;
    const need = max ? 0 : C.xpToNext(level);
    const into = xp - start;
    return {
      xp, level, start, need, into, max,
      next: start + need,
      remaining: max ? 0 : need - into,
      pct: max ? 100 : Math.min(100, Math.floor((into / need) * 100)),
      title: titleFor(level),
    };
  }

  // ---------- serijos ir statistika ----------
  const doneDates = () => Object.keys(state.completions).filter((k) => Object.keys(state.completions[k]).length).sort();

  /**
   * Bendra serija skaičiuojama pagal įprotį „Įvykdyti svarb. užduotis": diena įsiskaito tik tada,
   * kai tą dieną atliktos visos A prioriteto užduotys. Dienos, kurioms šis įprotis
   * nesuplanuotas, seriją praleidžia (nenutraukia). Jei įpročio nėra – senoji taisyklė (bet koks atlikimas).
   */
  const streakHabit = () => state.tasks.find(isAutoHabit);

  /** Ilgiausia įpročio serija per visą istoriją (nesuplanuotos dienos nenutraukia). */
  function longestHabitRun(task) {
    const done = (k) => !!(state.completions[k] && state.completions[k][task.id]);
    const dates = Object.keys(state.completions).filter(done).sort();
    if (!dates.length) return 0;
    const end = today();
    let best = 0;
    let run = 0;
    for (let d = dates[0], i = 0; d <= end && i < 5000; d = addDays(d, 1), i++) {
      if (!task.days.includes(weekday(d))) continue;
      if (done(d)) { run++; best = Math.max(best, run); } else if (d !== end) run = 0;
    }
    return best;
  }

  function currentStreak() {
    const h = streakHabit();
    if (h) return habitStreak(h);
    const set = new Set(doneDates());
    let d = today();
    if (!set.has(d)) d = addDays(d, -1); // šiandiena dar nesibaigė – serija nenutrūko
    let n = 0;
    while (set.has(d)) { n++; d = addDays(d, -1); }
    return n;
  }

  function longestRun(dates) {
    let best = 0;
    let run = 0;
    let prev = null;
    dates.forEach((d) => {
      run = prev && addDays(prev, 1) === d ? run + 1 : 1;
      best = Math.max(best, run);
      prev = d;
    });
    return best;
  }

  function stats() {
    const xp = totalXp();
    const li = levelInfo(xp);
    let tasksDone = 0;
    let earlyDays = 0;
    let bestDay = 0;
    Object.values(state.completions).forEach((day) => {
      const list = Object.values(day);
      tasksDone += list.length;
      bestDay = Math.max(bestDay, list.length);
      if (list.some((c) => new Date(c.at).getHours() < 6)) earlyDays++;
    });
    const habits = state.tasks.filter((t) => t.type === 'habit');
    const dd = doneDates();
    const sh = streakHabit();
    const bonusDates = state.xpLog.filter((l) => l.kind === 'bonus').map((l) => l.date).sort();
    return {
      totalXp: xp,
      level: li.level,
      levelInfo: li,
      streak: currentStreak(),
      streakToday: sh
        ? !!(state.completions[today()] && state.completions[today()][sh.id])
        : !!(state.completions[today()] && Object.keys(state.completions[today()]).length),
      longestStreak: sh ? longestHabitRun(sh) : longestRun(dd),
      tasksDone,
      activeDays: new Set([...state.activeDays, ...dd]).size,
      perfectRun: longestRun(bonusDates),
      earlyDays,
      bestDay,
      importantDone: state.tasks.filter((t) => t.type === 'once' && t.doneDate && t.important).length,
      habitBest: habits.reduce((m, t) => Math.max(m, habitStreak(t)), 0),
    };
  }

  // ---------- įpročių statistika ----------
  function habitHistory(task, days = 7) {
    const t = today();
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const k = addDays(t, -i);
      out.push({
        key: k,
        wd: weekday(k),
        scheduled: task.days.includes(weekday(k)) && (!task.createdKey || task.createdKey <= k),
        done: !!(state.completions[k] && state.completions[k][task.id]),
        isToday: k === t,
      });
    }
    return out;
  }

  function habitStreak(task) {
    let d = today();
    let n = 0;
    const done = (k) => !!(state.completions[k] && state.completions[k][task.id]);
    if (task.days.includes(weekday(d)) && !done(d)) d = addDays(d, -1);
    for (let i = 0; i < 2000; i++) {
      if (task.createdKey && d < task.createdKey) break;
      if (task.days.includes(weekday(d))) {
        if (done(d)) n++;
        else break;
      }
      d = addDays(d, -1);
    }
    return n;
  }

  // ---------- pasiekimai ----------
  function checkAchievements() {
    const s = stats();
    const unlocked = [];
    C.ACHIEVEMENTS.forEach((a) => {
      if (!state.achievements[a.id] && (s[a.stat] || 0) >= a.goal) {
        state.achievements[a.id] = new Date().toISOString();
        unlocked.push(a);
        notify(a.icon, `Naujas pasiekimas: ${a.name}`, a.text);
      }
    });
    return unlocked;
  }

  // ---------- pranešimai ----------
  function notify(icon, title, text) {
    state.notifications.unshift({ id: uid(), at: new Date().toISOString(), icon, title, text, read: false });
    state.notifications = state.notifications.slice(0, 50);
  }
  const unreadCount = () => state.notifications.filter((n) => !n.read).length;
  function markAllRead() {
    if (!unreadCount()) return;
    state.notifications.forEach((n) => { n.read = true; });
    commit();
  }

  // ---------- draugai (profilio kodas) ----------
  const CODE_PREFIX = 'LU1';
  function b64urlEncode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  function checksum(s) {
    let h = 7;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 46656;
    return h.toString(36).padStart(3, '0');
  }

  /** Mano profilio kodas: vardas, XP, lygis, serija, ilgiausia serija, atliktos užduotys, laikas. */
  function myCode() {
    const s = stats();
    const name = state.profile.name.replace(/\|/g, '/').slice(0, 30);
    const payload = [state.profile.id, name, s.totalXp, s.level, s.streak, s.longestStreak, s.tasksDone, Math.floor(Date.now() / 60000)].join('|');
    const body = b64urlEncode(payload);
    return `${CODE_PREFIX}-${body}-${checksum(body)}`;
  }

  function parseCode(raw) {
    const clean = String(raw || '').replace(/\s+/g, '');
    const m = clean.match(/LU1-([A-Za-z0-9_-]+)-([0-9a-z]{3})/);
    if (!m) throw new Error('Kodas neatpažintas. Patikrink, ar nukopijavai visą kodą.');
    if (checksum(m[1]) !== m[2]) throw new Error('Kodas sugadintas – trūksta simbolių.');
    const p = b64urlDecode(m[1]).split('|');
    if (p.length < 8) throw new Error('Kodas neatpažintas.');
    return {
      id: p[0], name: p[1], xp: Number(p[2]) || 0, level: Number(p[3]) || 1, streak: Number(p[4]) || 0,
      best: Number(p[5]) || 0, tasks: Number(p[6]) || 0, updatedAt: new Date(Number(p[7]) * 60000).toISOString(),
    };
  }

  function addFriend(raw) {
    const f = parseCode(raw);
    if (f.id === state.profile.id) throw new Error('Tai tavo paties kodas.');
    const existing = state.friends.find((x) => x.id === f.id);
    if (existing) Object.assign(existing, f);
    else state.friends.push({ ...f, addedAt: new Date().toISOString() });
    commit();
    return { friend: f, updated: !!existing };
  }
  function removeFriend(id) {
    state.friends = state.friends.filter((f) => f.id !== id);
    commit();
  }

  // ---------- kalendorius ----------
  const REPEATS = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
  function cleanEvent(data) {
    const allDay = !!data.allDay;
    let start = allDay ? null : (data.start || '09:00');
    let end = allDay ? null : (data.end || null);
    if (!allDay && (!end || end <= start)) {
      const [h, m] = start.split(':').map(Number);
      const mins = Math.min(h * 60 + m + 60, 23 * 60 + 59);
      end = `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
    }
    return {
      title: String(data.title || '').trim() || '(Be pavadinimo)',
      date: data.date || today(), allDay, start, end,
      color: data.color || 'gold',
      location: String(data.location || '').trim(),
      note: String(data.note || '').trim(),
      repeat: REPEATS.includes(data.repeat) ? data.repeat : 'none',
    };
  }
  function addEvent(data) {
    const ev = { id: uid(), ...cleanEvent(data), exdates: [], createdAt: new Date().toISOString() };
    state.events.push(ev);
    commit();
    return ev;
  }
  function updateEvent(id, data) {
    const ev = state.events.find((e) => e.id === id);
    if (!ev) return;
    Object.assign(ev, cleanEvent(data));
    commit();
  }
  /** Ištrina įvykį. Pasikartojančiam su `onlyDate` – tik tą vieną kartą. */
  function deleteEvent(id, onlyDate) {
    const ev = state.events.find((e) => e.id === id);
    if (!ev) return;
    if (onlyDate && ev.repeat !== 'none') {
      ev.exdates = [...new Set([...(ev.exdates || []), onlyDate])];
    } else {
      state.events = state.events.filter((e) => e.id !== id);
    }
    commit();
  }
  /** Ar įvykis vyksta nurodytą dieną (įskaitant pasikartojimus). */
  function occursOn(ev, date) {
    if (date < ev.date || (ev.exdates && ev.exdates.includes(date))) return false;
    if (ev.repeat === 'none' || !ev.repeat) return date === ev.date;
    if (ev.repeat === 'daily') return true;
    if (ev.repeat === 'weekdays') return weekday(date) <= 5;
    if (ev.repeat === 'weekly') return weekday(date) === weekday(ev.date);
    if (ev.repeat === 'monthly') return date.slice(8) === ev.date.slice(8);
    if (ev.repeat === 'yearly') return date.slice(5) === ev.date.slice(5);
    return false;
  }
  /** Tos dienos įvykiai: pirmiausia „visą dieną", tada pagal pradžios laiką. */
  function eventsOn(date) {
    return state.events.filter((e) => occursOn(e, date)).sort((a, b) =>
      (b.allDay - a.allDay) || String(a.start).localeCompare(String(b.start)) || String(b.end).localeCompare(String(a.end)));
  }
  /** Vienkartinės užduotys, rodomos tą dieną kalendoriuje (ta pati logika kaip misijose). */
  function tasksOn(date) {
    return state.tasks.filter((t) => t.type === 'once' && isDue(t, date))
      .sort((a, b) => (!!a.doneDate - !!b.doneDate) || prioCompare(a, b));
  }

  // ---------- eksportas / importas ----------
  function exportJson() {
    return JSON.stringify({ app: 'LEVEL UP', format: 1, exportedAt: new Date().toISOString(), state }, null, 2);
  }
  function importJson(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Failas nėra tinkamas JSON.'); }
    const s = data && data.state;
    if (!s || !s.profile || !Array.isArray(s.tasks) || !Array.isArray(s.xpLog) || typeof s.completions !== 'object') {
      throw new Error('Šis failas nėra LEVEL UP atsarginė kopija.');
    }
    state = Object.assign(emptyState(), s);
    if (!Array.isArray(state.events)) state.events = [];
    normalizePriorities();
    ensureAutoHabit();
    touchDay();
    syncBonus(today());
    commit();
    return flush();
  }
  /** Pakeičia visą būseną (sinchronizacija iš kito įrenginio). */
  function replaceState(s) {
    if (!s || !s.profile || !Array.isArray(s.tasks) || !Array.isArray(s.xpLog)) throw new Error('Netinkami sinchronizuoti duomenys.');
    state = Object.assign(emptyState(), s);
    if (!Array.isArray(state.events)) state.events = [];
    state.settings = Object.assign({ sound: true }, state.settings);
    state.tasks.forEach((t) => { t.xp = C.TASK_XP; });
    normalizePriorities();
    ensureAutoHabit();
    touchDay();
    syncBonus(today());
    commit();
  }
  async function resetAll() {
    await LU.db.clear();
    state = emptyState();
    subs.forEach((fn) => fn());
  }

  return {
    get state() { return state; },
    load, save, flush, commit, subscribe,
    createProfile, updateProfile, touchDay,
    dueTasks, addTask, updateTask, deleteTask, toggleTask, toggleHabitDay, setPriority, prioLabel, prioCompare, prioSiblings, syncBonus, isAutoHabit, requiredDue,
    totalXp, levelInfo, levelStartXp, titleFor, levelIcon, stats,
    habitHistory, habitStreak, checkAchievements,
    unreadCount, markAllRead,
    myCode, parseCode, addFriend, removeFriend,
    exportJson, importJson, replaceState, resetAll,
    addEvent, updateEvent, deleteEvent, eventsOn, tasksOn, isDue,
    util: { today, dateKey, parseKey, addDays, weekday, uid },
  };
})();
