import { TOKEN_HEADER } from './waitlist-api';
import { isValidEmail, trimEmail } from './waitlist-email';

// ─────────────────────────────────────────────────────────────────────────────
// The release notice form on /omnis: one address, sent to POST /api/waitlist
// (waitlist-api.ts). The Worker writes the Turnstile site key on the form
// (data-sitekey) where it has one; the widget is loaded then, as the form
// comes near, and shows only when Cloudflare asks for an interaction. With a
// site key, nothing is sent before Turnstile has issued a token: a submission
// waits for it, for as long as the person takes, and the address stays as it
// was sent (read only) until the answer comes.
// ─────────────────────────────────────────────────────────────────────────────

export const MESSAGES = {
    checking: '送信の前に確認しています。確認の欄が表示されたら、操作してください。',
    sending: '送信しています。',
    done: '登録しました。案内の準備ができたら、このアドレスにお送りします。',
    invalid: 'メールアドレスの形式を確かめてください。',
    challenge: '確認を終えられませんでした。もう一度お試しください。',
    limited: '送信が続いたため、受け付けを一時的に止めています。しばらくしてから、もう一度お試しください。',
    failed: '送信できませんでした。時間をおいて、もう一度お試しください。',
};

const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** Turnstile's normal widget is 300px wide: below that, or on a phone this narrow, its compact one (150px) */
const NORMAL_WIDGET = 300;
const NARROW_SCREEN = 380;

interface Turnstile {
    render(container: HTMLElement, options: Record<string, unknown>): string;
    reset(widgetId: string): void;
    remove(widgetId: string): void;
}

interface Challenge {
    /** Loads Turnstile and renders the widget, once */
    start(): void;
    /** The token Turnstile has issued and no submission has spent, or null */
    token(): string | null;
    /** Turnstile could not be loaded or shown: no token will come without a reset */
    failed(): boolean;
    /** Asks for a new token: after each submission, and to try again after a failure (a script that did not load is loaded again) */
    reset(): void;
    /** Renders the widget again in the size the width now asks for, when that changed (its token goes with it) */
    fit(): void;
}

/**
 * Turnstile on `container`. `issued` is called with each new token; `lost` when the
 * one it was working on will not come (an error, a timed out interaction, an
 * expired token, or the script not loading).
 */
function createChallenge(container: HTMLElement, sitekey: string, issued: () => void, lost: () => void): Challenge {
    let widget: string | null = null;
    let api: Turnstile | null = null;
    let current: string | null = null;
    let failed = false;
    let started = false;
    let size = '';
    const fail = () => {
        current = null;
        failed = true;
        lost();
    };
    /** compact where the normal widget would not fit: a narrow panel, or a phone this narrow */
    const sizeNow = () => container.clientWidth < NORMAL_WIDGET || window.innerWidth <= NARROW_SCREEN ? 'compact' : 'normal';

    function render() {
        if (!api) return;
        size = sizeNow();
        try {
            widget = api.render(container, {
                sitekey,
                action: 'waitlist',
                appearance: 'interaction-only',
                size,
                theme: document.body.classList.contains('dark-mode') ? 'dark' : 'light',
                'refresh-expired': 'auto',
                callback: (token: string) => {
                    current = token;
                    failed = false;
                    issued();
                },
                'expired-callback': () => {
                    current = null;
                    lost();
                },
                'timeout-callback': () => {
                    current = null;
                    lost();
                },
                'error-callback': () => {
                    fail();
                    // Handled here: the form says so
                    return true;
                },
            });
        } catch {
            fail();
        }
    }

    function start() {
        if (started) return;
        started = true;
        const script = document.createElement('script');
        script.src = TURNSTILE_SCRIPT;
        script.async = true;
        script.onload = () => {
            api = (window as unknown as { turnstile?: Turnstile }).turnstile ?? null;
            if (!api) return fail();
            render();
        };
        script.onerror = () => {
            // Gone, so that the next try loads it again
            script.remove();
            started = false;
            fail();
        };
        document.head.append(script);
    }

    return {
        start,
        token: () => current,
        failed: () => failed,
        reset() {
            current = null;
            failed = false;
            if (!api) {
                start();
                return;
            }
            if (widget === null) return;
            try {
                api.reset(widget);
            } catch {
                failed = true;
            }
        },
        fit() {
            if (!api || widget === null || sizeNow() === size) return;
            try {
                api.remove(widget);
            } catch { }
            widget = null;
            current = null;
            render();
        },
    };
}

export function mountWaitlist(form: HTMLFormElement) {
    const fields = form.querySelector<HTMLFieldSetElement>('.waitlist-fields')!;
    const input = form.querySelector<HTMLInputElement>('#waitlist-email')!;
    const trap = form.querySelector<HTMLInputElement>('#waitlist-website')!;
    const submit = form.querySelector<HTMLButtonElement>('.waitlist-submit')!;
    const status = form.querySelector<HTMLElement>('#waitlist-status')!;
    const sitekey = form.dataset.sitekey ?? '';

    const show = (message: string, state: 'busy' | 'done' | 'error' | '') => {
        status.textContent = message;
        form.dataset.state = state;
    };
    /** The address as it is sent, kept from being changed until the answer comes */
    const lock = (locked: boolean) => {
        input.readOnly = locked;
        submit.disabled = locked;
        if (locked) form.setAttribute('aria-busy', 'true');
        else form.removeAttribute('aria-busy');
    };

    // idle, waiting for Turnstile's token, or sending
    let state: 'idle' | 'waiting' | 'sending' = 'idle';
    const challenge = sitekey ? createChallenge(form.querySelector<HTMLElement>('#waitlist-challenge')!, sitekey,
        () => { if (state === 'waiting') void send(); },
        () => {
            if (state !== 'waiting') return;
            state = 'idle';
            lock(false);
            show(MESSAGES.challenge, 'error');
        }) : null;

    // Without this script the form is disabled (omnis.html): a plain submission would carry no token
    fields.disabled = false;

    if (challenge) {
        // The widget in the size the width asks for, as it crosses NARROW_SCREEN or the panel narrows;
        // not while a submission waits for it or is sent
        const refit = () => { if (state === 'idle') challenge.fit(); };
        window.matchMedia(`(max-width: ${NARROW_SCREEN}px)`).addEventListener('change', refit);
        new ResizeObserver(refit).observe(form.querySelector<HTMLElement>('#waitlist-challenge')!.parentElement!);
        // Loaded as the form comes near, or when it is used first
        const near = new IntersectionObserver(([entry]) => {
            if (!entry?.isIntersecting) return;
            near.disconnect();
            challenge.start();
        }, { rootMargin: '200px' });
        near.observe(form);
        input.addEventListener('focus', () => challenge.start(), { once: true });
    }

    input.addEventListener('input', () => {
        if (input.getAttribute('aria-invalid') === 'true') input.removeAttribute('aria-invalid');
    });

    async function send() {
        state = 'sending';
        lock(true);
        show(MESSAGES.sending, 'busy');
        const token = challenge?.token() ?? null;
        let message = MESSAGES.failed;
        let done = false;
        try {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            // In a header: the token may be as long as the body may be (waitlist-api.ts)
            if (token) headers[TOKEN_HEADER] = token;
            const response = await fetch('/api/waitlist', {
                method: 'POST',
                headers,
                credentials: 'same-origin',
                body: JSON.stringify({ email: trimEmail(input.value), website: trap.value }),
            });
            const body = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
            if (response.ok && body?.ok) {
                done = true;
                message = MESSAGES.done;
            } else if (response.status === 400 && body?.error === 'invalid_email') {
                input.setAttribute('aria-invalid', 'true');
                message = MESSAGES.invalid;
            } else if (response.status === 429) {
                message = MESSAGES.limited;
            }
        } catch {
            // Offline or blocked: the message asks to try again
        }
        state = 'idle';
        // The token is spent: a new one for the next submission
        challenge?.reset();
        if (done) {
            // Registered: the fields go, the message stays where they were
            fields.hidden = true;
            form.removeAttribute('aria-busy');
            show(message, 'done');
        } else {
            lock(false);
            show(message, 'error');
        }
    }

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (state !== 'idle') return;
        if (!isValidEmail(trimEmail(input.value))) {
            input.setAttribute('aria-invalid', 'true');
            show(MESSAGES.invalid, 'error');
            input.focus();
            return;
        }
        if (challenge && !challenge.token()) {
            // After an error, ask again (and load a script that did not load); the wait below ends
            // with the new token, or with another failure
            if (challenge.failed()) challenge.reset();
            // Nothing is sent without a token: wait for it, without a time limit
            state = 'waiting';
            lock(true);
            show(MESSAGES.checking, 'busy');
            challenge.start();
            return;
        }
        void send();
    });
}
