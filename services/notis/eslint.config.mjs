import { defineConfig } from "eslint/config";
import { nextBase, personalDataInLogSelectors } from "../../eslint.shared.mjs";

export default defineConfig([{
    ignores: [".next/**", "generated/**"],
}, nextBase, {
    files: ["**/*.{ts,tsx,mjs}"],
    rules: {
        // alert() writes to the console and to Discord; notify() posts to
        // Discord and logs the result, and its caller writes its own log line. Most files
        // import them as sendAlert and sendNotify, a handler can get one as
        // deps.alert, and the Bird webhook handlers call the alert that
        // webhookAlert() returns. The fields are a reader's own data in Notis.
        "no-restricted-syntax": ["error", ...personalDataInLogSelectors({
            calls: ["alert", "notify", "sendAlert", "sendNotify"],
            methods: ["alert", "notify"],
            factories: ["webhookAlert"],
            fields: ["userName", "profileText", "memory", "e164", "readerWords"],
        })],
    },
}]);
