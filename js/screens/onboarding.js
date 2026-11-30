// PIRMAS PALEIDIMAS: vardo klausimas.
window.LU = window.LU || {};
LU.screens = LU.screens || {};

LU.screens.onboarding = (() => {
  const { icon, esc, toast } = LU.ui;
  const S = LU.store;

  function render() {
    return `
    <div class="relative min-h-[100dvh] flex flex-col items-center justify-center px-5 py-10 overflow-hidden">
      <div class="relative w-full max-w-md fade-in">
        <div class="text-center">${LU.app.logo('lg')}</div>

        <h1 class="mt-12 text-center text-[30px] sm:text-[40px] font-semibold tracking-tight leading-tight">Pradėk savo žaidimą</h1>
        <p class="mt-4 text-center text-muted leading-relaxed">Atlik užduotis, rink XP ir kilk lygiais. Mažais žingsniais kiekvieną dieną.</p>

        <form data-onb class="card card-pad mt-8 space-y-4">
          <label class="label" for="onb-name">Kuo tu vardu?</label>
          <input id="onb-name" class="field !h-14 text-lg font-semibold" maxlength="30" placeholder="Tavo vardas" autocomplete="given-name" autofocus>
          <p data-err class="hidden text-sm text-red-400">Įrašyk savo vardą.</p>
          <button type="submit" class="btn-gold w-full">Pradėti žaidimą ${icon('arrow-right', 'w-5 h-5')}</button>
        </form>

        ${LU.sync.ready() ? `<button data-action="sync" data-mode="join" class="mt-4 w-full btn-ghost !h-12 text-sm">${icon('refresh-cw', 'w-4 h-4')} Jau naudoji kitame įrenginyje? Įvesk kodą</button>` : ''}
        <p class="mt-6 text-center text-sm text-muted">
          Turi atsarginę kopiją?
          <label class="text-gold font-bold cursor-pointer hover:underline">Importuoti<input type="file" accept="application/json,.json" class="sr-only" data-onb-import></label>
        </p>
      </div>
    </div>`;
  }

  function mount(el) {
    const form = el.querySelector('[data-onb]');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = el.querySelector('#onb-name').value.trim();
      if (!name) {
        el.querySelector('[data-err]').classList.remove('hidden');
        return;
      }
      location.hash = '#/';
      S.createProfile(name);
      toast(`Labas, ${name}!`, { icon: 'check', ms: 2200 });
    });
    el.querySelector('[data-onb-import]').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        await S.importJson(await f.text());
        toast('Duomenys importuoti', { icon: 'check' });
      } catch (err) {
        toast(err.message, { icon: 'triangle-alert', tone: 'error', ms: 4000 });
      }
    });
  }

  return { render, mount };
})();
