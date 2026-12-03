// Separate bundles can run on the same page, so keep the guard on that page's window.
const shown = Symbol.for('esp-9.dev/console-hire');
const page = window as Window & { [shown]?: true };

if (!page[shown]) {
    page[shown] = true;
    console.log(
        '%cHIRE ME!\n' +
        '%cZero console errors. 100% open for work.\n' +
        "Dev, AI workflows, consulting & teaching — let's ship something cool.\n" +
        '%c→ https://esp-9.dev/hire',
        'font-size: 48px; font-weight: 900; font-family: system-ui, sans-serif; color: #3b82f6; background-color: #0b1220; padding: 0 6px;',
        'font-size: 14px; font-family: system-ui, sans-serif; color: #f8fafc; background-color: #0b1220;',
        '', // Use the console's default link styling for the plain URL.
    );
}
