/** A problem with the content source, worded so it can be printed as is */
export class BlogSourceError extends Error {
    override name = 'BlogSourceError';
}

type Env = Record<string, string | undefined>;

interface Access {
    domain: string;
    apiKey: string;
}

/** Names of the credentials that are not set. They are kept in the local .env and in GitHub Secrets. */
function missingCredentials(env: Env): string[] {
    return ['MICROCMS_SERVICE_DOMAIN', 'MICROCMS_API_KEY'].filter((name) => !env[name]);
}

/** The service domain with the key, or the error that says what is wrong with them. */
export function microCmsAccess(env: Env, buildSource: string): Access {
    const domain = env.MICROCMS_SERVICE_DOMAIN;
    const apiKey = env.MICROCMS_API_KEY;
    if (!domain || !apiKey) {
        throw new BlogSourceError(
            `Missing ${missingCredentials(env).join(' and ')}. ${buildSource}: ` +
            'set both variables in .env, or as GitHub Secrets for the deploy workflow.',
        );
    }
    // The key is only ever sent to <domain>.microcms.io
    if (!/^[a-z0-9-]+$/i.test(domain)) {
        throw new BlogSourceError('MICROCMS_SERVICE_DOMAIN must be the subdomain only: the "xxx" of xxx.microcms.io.');
    }
    return { domain, apiKey };
}

/**
 * One read from microCMS. Returns its answer once microCMS has accepted the request; anything else is an error.
 * Errors name the endpoint and never the URL, so the service domain and the key stay out of logs.
 */
export async function requestMicroCms(access: Access, endpoint: string, query: URLSearchParams, credentialHint: string): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(`https://${access.domain}.microcms.io/api/v1/${endpoint}?${query}`, {
            headers: { 'X-MICROCMS-API-KEY': access.apiKey },
            // A redirect would take the key to another host
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
        });
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        const reason = typeof code === 'string' ? code : (error as Error).name;
        throw new BlogSourceError(`No answer from microCMS for /${endpoint} (${reason}).`);
    }
    if (!response.ok) throw await refusal(response, access, endpoint, credentialHint);
    return response;
}

/** The error for an answer that is not a success. */
async function refusal(response: Response, { domain, apiKey }: Access, endpoint: string, credentialHint: string): Promise<BlogSourceError> {
    // microCMS explains itself in `message`. It is quoted as one short line, without the domain or the key should it repeat them.
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const message = typeof body?.message === 'string'
        ? body.message.replaceAll(domain, '***').replaceAll(apiKey, '***').replace(/\s+/g, ' ').trim().slice(0, 200)
        : '';
    const said = message && ` It said: ${message.replace(/\.?$/, '.')}`;
    // These mean a wrong key, a key without the permission, or a wrong service
    const check = [401, 403, 404].includes(response.status) ? ` ${credentialHint}` : '';
    return new BlogSourceError(`microCMS answered ${response.status} for /${endpoint}.${said}${check}`);
}

/** Query for one page of a list, starting after the contents already read. */
export function microCmsListQuery(fields: string, orders: string, offset: number): URLSearchParams {
    return new URLSearchParams({ fields, orders, limit: '100', offset: String(offset) });
}
