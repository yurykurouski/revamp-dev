/** Cloudflare Turnstile, loaded only where the public check form needs it (REV-259); explicit rendering, no auto-scan */
export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export interface TurnstileApi {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/**
 * Adds Cloudflare's script once and resolves with its API. A failed load clears the cache, so a later call (the
 * widget's Retry button) tries again. Nothing else in the dashboard loads this script.
 */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    const fail = (): void => {
      loading = null;
      script.remove();
      reject(new Error('The Turnstile script could not be loaded'));
    };
    script.addEventListener('load', () => (window.turnstile ? resolve(window.turnstile) : fail()));
    script.addEventListener('error', fail);
    document.head.appendChild(script);
  });
  return loading;
}
