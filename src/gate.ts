/**
 * Password wall shown before the app loads.
 *
 * The site is static, so this is a privacy screen rather than real security:
 * only a SHA-256 hash of the answer is shipped, never the answer itself.
 */
import '@fontsource-variable/noto-sans/wdth.css';
// Load the app's stylesheet with this entry so it is ready before the app is shown.
import './style.css';

const ANSWER_HASH = 'dd1c5bd5cff9a4e2cbd4307a35af13d0cfaeb65d3aba424567cfd8ec43e7fab6';
const KEY = 'tmv:unlocked';

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const normalize = (s: string) => s.trim().toLowerCase();

/** Show the loading screen, load the app, then reveal it once it has rendered. */
async function unlock() {
  const root = document.documentElement;
  root.classList.add('booting');
  document.getElementById('gate')?.remove();
  try {
    await import('./main');
    await document.fonts.ready;
  } catch (e) {
    console.error(e);
  }
  document.body.classList.remove('locked');
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  root.classList.add('booted');
  setTimeout(() => {
    document.getElementById('boot')?.remove();
    root.classList.remove('booting', 'booted', 'auth');
  }, 350);
}

const remembered = (() => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
})();

if (remembered === ANSWER_HASH) {
  void unlock();
} else {
  const form = document.getElementById('gate-form') as HTMLFormElement;
  const input = document.getElementById('gate-input') as HTMLInputElement;
  const error = document.getElementById('gate-error') as HTMLElement;
  input.focus();
  input.addEventListener('input', () => {
    error.hidden = true;
    input.removeAttribute('aria-invalid');
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if ((await sha256(normalize(input.value))) === ANSWER_HASH) {
      try {
        localStorage.setItem(KEY, ANSWER_HASH);
      } catch {
        /* private mode: just unlock for this visit */
      }
      void unlock();
    } else {
      error.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.select();
    }
  });
}
