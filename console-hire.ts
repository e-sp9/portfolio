try {
    // Separate bundles can run on the same page, so keep the guard on that page's window.
    const shown = Symbol.for('e-sp9.dev/console-hire');
    const page = window as Window & { [shown]?: true };

    if (!page[shown]) {
        page[shown] = true;
        console.log(
            '%cHIRE ME!\n' +
            '%cZero console errors. 100% open for work.\n' +
            "Dev, AI workflows, consulting & teaching — let's ship something cool.\n" +
            '%c→ https://e-sp9.dev/hire',
            'font-size: 48px; font-weight: 900; font-family: system-ui, sans-serif; color: #3b82f6; text-shadow: 0 2px 0 rgba(15, 23, 42, 0.25);',
            'font-size: 14px; line-height: 1.6;',
            '', // Use the console's default link styling for the plain URL.
        );
    }
} catch { }
