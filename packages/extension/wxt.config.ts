import { defineConfig } from "wxt";

// Public half of the development signing key. It pins the extension id to
// gffblmdfadpppiemohdncfifdjchglcg for unpacked installs, so the relay's --widget-origin stays valid.
// The Chrome Web Store assigns its own id and does not accept this field.
const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA8AOFiNVLOG1hJIEwFkErJSP7xY1YgRrjnQTcV24x6XsZU6JkWTWu7BrTZd2y5qqYz47T+f1W+uBvc5n50pOrl9VUFRUUdVSw7gtBYy4X8fkwqra5Gm9Qj2vWgFnrD0IYgiT7fyArwqYB+JQvnMoeafxV9D1FVDVbwzEWOu/RkYG9fx195mK29gwDIET7cq3QbGiYuzH35IzxnVcS56XwLLw4UWTEGQEfrKn4TD38JmjCvfIy8Ey9Xs+Cb97r51kspqmjvHvo7H5bDMWDpfdqmp6T2R5OIXMpVcVChy5vACGKsIePOnvMnM0Z3SQWDaRkc76dSX4k442mhmobJZZ5RwIDAQAB";

export default defineConfig({
  srcDir: "src",
  manifest: {
    name: "friction",
    description: "Block sites or add friction to them. Configurable by local AI agents over MCP.",
    // WebSocket traffic keeps the service worker alive from Chrome 116.
    minimum_chrome_version: "116",
    key: DEV_KEY,
    permissions: ["storage", "unlimitedStorage", "alarms", "tabs", "webNavigation", "idle"],
    host_permissions: ["<all_urls>"],
    action: { default_title: "friction" },
  },
});
