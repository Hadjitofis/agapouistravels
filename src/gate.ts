/**
 * Password wall shown before the app loads.
 *
 * The site is static, so this is a privacy screen rather than real security:
 * only a SHA-256 hash of the answer is shipped, never the answer itself.
 */
import '@fontsource-variable/noto-sans/wdth.css';

const ANSWER_HASH = 'dd1c5bd5cff9a4e2cbd4307a35af13d0cfaeb65d3aba424567cfd8ec43e7fab6';
const KEY = 'tmv:unlocked';

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const normalize = (s: string) => s.trim().toLowerCase();

function unlock() {
  document.getElementById('gate')?.remove();
  document.body.classList.remove('locked');
  void import('./main');
}

const remembered = (() => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
})();

if (remembered === ANSWER_HASH) {
  unlock();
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
      unlock();
    } else {
      error.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.select();
    }
  });
}
