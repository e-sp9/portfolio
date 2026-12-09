import { defineConfig } from '@playwright/test';

export default defineConfig({
    testMatch: '*.e2e.ts',
    expect: { timeout: 10_000 },
    use: {
        viewport: { width: 900, height: 640 },
        launchOptions: {
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        },
    },
});
