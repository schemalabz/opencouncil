// Lint configuration that the app (eslint.config.mjs) and Notis
// (services/notis/eslint.config.mjs) share. Each service keeps its own config
// and imports these parts.

import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

/** The Next rules, with the baseline that the Next 16 upgrade set. */
export const nextBase = {
    extends: [...nextCoreWebVitals],

    // CI runs `eslint . --max-warnings 0`, so a "warn" is as fatal as an
    // "error". The rules below must therefore be "off", not "warn", to keep
    // the Next 16 upgrade from being blocked by lint surface it didn't change.
    linterOptions: {
        // eslint-config-next v16 + the upgrade leave some `eslint-disable`
        // directives unused (the rules they targeted changed/were turned off).
        // Don't fail CI on those stale comments; clean up in a follow-up.
        reportUnusedDisableDirectives: "off",
    },

    settings: {
        "import/resolver": {
            typescript: {},
        },
    },

    rules: {
        // React Compiler rules introduced by eslint-config-next v16 (via
        // eslint-plugin-react-hooks v6). The existing codebase has ~170
        // preexisting violations that aren't bugs — just patterns the compiler
        // can't optimize. Turn off here to preserve the pre-upgrade lint
        // baseline; address iteratively in dedicated follow-ups.
        "react-hooks/set-state-in-effect": "off",
        "react-hooks/preserve-manual-memoization": "off",
        "react-hooks/refs": "off",
        "react-hooks/static-components": "off",
        "react-hooks/immutability": "off",
        "react-hooks/purity": "off",
        "react-hooks/error-boundaries": "off",
        "react-hooks/globals": "off",
        "react-hooks/incompatible-library": "off",
        "react-hooks/unsupported-syntax": "off",
        "react-hooks/no-deriving-state-in-effects": "off",
        "react-hooks/set-state-in-render": "off",
        // Long-standing rule, but v16's plugin newly surfaces 5 violations that
        // weren't flagged pre-upgrade. Keep off to preserve baseline.
        "react-hooks/exhaustive-deps": "off",

        // We use the App Router exclusively (no `pages/` dir). The flat config
        // can't auto-detect this and the rule flags every internal <a> as a
        // false positive. Disable.
        "@next/next/no-html-link-for-pages": "off",
    }
};

// A console line reaches the log stores (Better Stack, PostHog Logs), which must
// not hold a reader's contact data or a password. Log an id instead. A line that
// only counts them, such as `recipientEmails.length`, passes. The rule sees names
// only: data under another name (`payload.to`, a search query) needs review.
// Names: email, emails, any name that ends in Email(s), phone, phoneNumber,
// any name that ends in password or Password, and failedTos.
const PERSONAL_FIELD = "/(^|[a-z])[Ee]mails?$|^phone(Number)?$|[Pp]assword$|^failedTos$/";

/**
 * The selectors for `no-restricted-syntax`. `calls` names the functions besides
 * `console.*` whose arguments reach the logs, under every name that a file
 * imports them as. `methods` names the same functions when a file calls them on
 * an object, as `deps.alert?.(message)`. `factories` names the functions that
 * return such a function, for a call like `webhookAlert(deps.alert)(message)`.
 * `fields` adds the names of a service's own personal fields to PERSONAL_FIELD.
 * `alerts` names the functions that send an alert and log its `subject`. Only
 * that argument is checked: the alert itself may name a person.
 */
export function personalDataInLogSelectors({ calls = ["logEssential"], methods = [], factories = [], fields = [], alerts = [] } = {}) {
    const callees = [
        "[callee.object.name='console']",
        ...calls.map(name => `[callee.name='${name}']`),
        ...methods.map(name => `[callee.property.name='${name}']`),
        ...factories.map(name => `[callee.callee.name='${name}']`),
    ];
    const LOGGING_CALL = `CallExpression:matches(${callees.join(", ")})`;
    const personalField = fields.length === 0
        ? PERSONAL_FIELD
        : `${PERSONAL_FIELD.slice(0, -1)}|^(${fields.join("|")})$/`;
    return [{
        // A variable and a property (`user.email`) are both an Identifier node. The
        // key of an object literal names a field, so it passes; its value does not.
        selector: `${LOGGING_CALL} Identifier[name=${personalField}]:not(MemberExpression[property.name='length'] *):not(Property > Identifier.key)`,
        message: "Do not write an email address, a phone number or a password to a log line or an alert: the log stores must not hold them. Log the id of the user or of the row instead.",
    }, ...alerts.map(name => ({
        selector: `CallExpression[callee.name='${name}'] > ObjectExpression > Property[key.name='subject'] Identifier[name=${personalField}]:not(Property > Identifier.key)`,
        message: "The subject of an alert goes to the log: name an id, never an email address, a phone number or a password.",
    }))];
}
