import type { Realm } from '@prisma/client';
import { LOCALES, urlPrefixForLocale, type AppLocale } from '@/i18n/config';
import { REALMS, getRealmContactPhone, telHref } from '@/lib/realm';
import { cyrillicToLatin } from '@/lib/serbian/transliterate';
import el from '../../messages/el.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';
import sr from '../../messages/sr.json';

type NotFoundTexts = typeof el.NotFoundPage;

const TEXTS: Record<AppLocale, NotFoundTexts> = {
    el: el.NotFoundPage,
    en: en.NotFoundPage,
    fr: fr.NotFoundPage,
    sr: sr.NotFoundPage,
    'sr-Latn': Object.fromEntries(
        Object.entries(sr.NotFoundPage).map(([key, text]) => [key, cyrillicToLatin(text)]),
    ) as NotFoundTexts,
};

// The paths of the lucide icons that src/app/[locale]/not-found.tsx shows.
const ICONS = {
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    phone: '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
    mail: '<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>',
};

const icon = (paths: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

// The rules of the Tailwind classes of the styled page, with the colours of
// the tokens in packages/ui/src/styles/tokens.css.
const STYLE = `@font-face{font-family:'Relative Book Pro';src:url('/fonts/relative-book-pro.woff2') format('woff2');font-display:swap}
*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;color:#0c0a09;font:16px/1.5 'Relative Book Pro',ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;text-align:center}
main{max-width:42rem;padding:2rem 1rem}
h1{font-size:6rem;line-height:1;font-weight:700;margin-bottom:2rem;background:linear-gradient(to right,#fc550a,#a4c0e1,#fc550a);background-size:200% 200%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 3s ease infinite}
@keyframes flow{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
h2{font-size:1.5rem;line-height:2rem;font-weight:400;margin-bottom:1rem}
.lead{font-size:1.125rem;line-height:1.625;color:#78716c;margin-bottom:2rem}
.lead span{display:block}
.actions{display:flex;flex-direction:column;gap:1rem;align-items:center;justify-content:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;min-width:200px;height:2.75rem;padding:0 2rem;font-size:.875rem;line-height:1.25rem;font-weight:500;text-decoration:none;color:#0c0a09;background:#fff;border:1px solid #e7e5e4}
.btn.primary{color:#fff;background:#f60;border-color:#f60;box-shadow:0 4px 6px -1px rgb(0 0 0/.1),0 2px 4px -2px rgb(0 0 0/.1)}
.back{margin-top:2rem;display:inline-flex;align-items:center;gap:.25rem;font:inherit;color:#78716c;background:none;border:0;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:4px}
.back:hover,.contact a:hover{color:#0c0a09}
.help{margin-top:3rem;padding:1.5rem;background:rgb(245 245 244/.5);border:1px solid #e7e5e4}
h3{font-size:1.125rem;line-height:1.75rem;font-weight:500;margin-bottom:1rem}
.help p{font-size:.875rem;line-height:1.25rem;color:#78716c;margin-bottom:1rem}
.contact{display:flex;flex-direction:column;gap:.75rem;justify-content:center;align-items:center}
.contact a{display:inline-flex;align-items:center;gap:.5rem;font-size:.875rem;line-height:1.25rem;color:#78716c;text-decoration:none}
@media (min-width:640px){h1{font-size:8rem}h2{font-size:1.875rem;line-height:2.25rem}.actions,.contact{flex-direction:row}}`;

function render(locale: AppLocale, realm: Realm, home: string): string {
    const t = TEXTS[locale];
    const phone = getRealmContactPhone(realm);
    const search = home === '/' ? '/search' : `${home}/search`;
    return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>404 · ${t.title}</title><style>${STYLE}</style></head><body><main>`
        + `<h1>404</h1><h2>${t.title}</h2>`
        + `<p class="lead"><span>${t.description}</span><span>${t.suggestion}</span></p>`
        + `<div class="actions"><a class="btn primary" href="${home}">${icon(ICONS.home)}${t.homeButton}</a><a class="btn" href="${search}">${icon(ICONS.search)}${t.searchButton}</a></div>`
        + `<button class="back" type="button" onclick="history.back()">${icon(ICONS.back)}${t.goBack}</button>`
        + `<div class="help"><h3>${t.helpTitle}</h3><p>${t.helpDescription}</p><div class="contact">`
        + `<a href="${telHref(phone)}">${icon(ICONS.phone)}${phone}</a><a href="mailto:hello@opencouncil.gr">${icon(ICONS.mail)}hello@opencouncil.gr</a>`
        + `</div></div></main></body></html>`;
}

const pages = new Map<string, string>();

/**
 * The 404 page that the proxy answers for a path that is not a page. It looks
 * like src/app/[locale]/not-found.tsx, but it is fixed text: a scanner sends
 * most of these requests, and the styled page costs a render of the locale
 * layout for each one. Each page is built once per process.
 *
 * `localePrefix` is the locale prefix of the path (`/en`, `/lat`) or an empty
 * string. Without a prefix the page is in the default locale of the realm.
 */
export function notFoundPageHtml(localePrefix: string, realm: Realm): string {
    const locale = LOCALES.find((l) => `/${urlPrefixForLocale(l)}` === localePrefix) ?? REALMS[realm].defaultLocale;
    const home = localePrefix || '/';
    const key = `${realm}|${locale}|${home}`;
    let page = pages.get(key);
    if (page === undefined) {
        page = render(locale, realm, home);
        pages.set(key, page);
    }
    return page;
}
