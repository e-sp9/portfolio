import { chromium } from '@playwright/test';
import { expect, test } from 'bun:test';
import { startHomeTestServer } from './home-test-server';

const labels = ['All posts', 'GitHub', 'X (Twitter)', 'Blog', 'Hire me'];

test('exposes each home link row by its visible label without decorative symbols', async () => {
    const server = startHomeTestServer();
    try {
        const browser = await chromium.launch();
        try {
            const page = await browser.newPage({ reducedMotion: 'reduce' });
            await page.route(url => url.origin !== server.url.origin, route => route.abort());
            await page.goto(server.url.href);

            const cdp = await page.context().newCDPSession(page);
            const { root } = await cdp.send('DOM.getDocument');
            const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
                nodeId: root.nodeId,
                selector: 'a.link-row',
            });
            const domLinks = await Promise.all(nodeIds.map(async nodeId =>
                (await cdp.send('DOM.describeNode', { nodeId })).node.backendNodeId,
            ));

            const { nodes } = await cdp.send('Accessibility.getFullAXTree');
            const links = domLinks.map(backendNodeId =>
                nodes.find(node => !node.ignored && node.role?.value === 'link' && node.backendDOMNodeId === backendNodeId),
            );
            expect(links.map(node => node?.name?.value)).toEqual(labels);

            // Each link has one exposed text node, which also supplies its name.
            const byId = new Map(nodes.map(node => [node.nodeId, node]));
            function exposedText(node: (typeof nodes)[number]): string[] {
                if (!node.ignored && node.role?.value === 'StaticText') return [String(node.name?.value ?? '')];
                return (node.childIds ?? []).flatMap(id => exposedText(byId.get(id)!));
            }
            expect(links.map(link => exposedText(link!))).toEqual(labels.map(label => [label]));
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop(true);
    }
}, 30_000);
