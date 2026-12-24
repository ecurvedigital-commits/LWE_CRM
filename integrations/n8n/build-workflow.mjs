// Builds lwe-genuine-leads.workflow.json (import it in n8n) from lead-filter.js.
// Run after changing lead-filter.js:  node integrations/n8n/build-workflow.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const filter = readFileSync(join(here, "lead-filter.js"), "utf8").replace(/\r\n/g, "\n").replace(/^export /gm, "");

// n8n Code node ("Run once for all items"): the Webhook node puts the form fields in json.body.
const jsCode = `${filter}
// --- n8n runner ---
return $input.all().map((item) => ({ json: checkLead(item.json.body ?? item.json) }));
`;

const workflow = {
  name: "LWE CRM – genuine website leads",
  nodes: [
    {
      parameters: { httpMethod: "POST", path: "lwe-lead", responseMode: "onReceived", options: { allowedOrigins: "*" } },
      id: "c1a0d6f2-0001-4c55-9a11-6e1f00000001",
      name: "Website form",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2,
      position: [0, 0],
      webhookId: "lwe-lead",
    },
    {
      parameters: { jsCode },
      id: "c1a0d6f2-0002-4c55-9a11-6e1f00000002",
      name: "Check lead",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [240, 0],
    },
    {
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict" },
          conditions: [{ id: "genuine", leftValue: "={{ $json.genuine }}", rightValue: true, operator: { type: "boolean", operation: "true", singleValue: true } }],
          combinator: "and",
        },
        options: {},
      },
      id: "c1a0d6f2-0003-4c55-9a11-6e1f00000003",
      name: "Genuine?",
      type: "n8n-nodes-base.if",
      typeVersion: 2,
      position: [480, 0],
    },
    {
      parameters: {
        method: "POST",
        url: "https://YOUR-CRM-DOMAIN/api/webhooks/website",
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        sendBody: true,
        specifyBody: "json",
        jsonBody: "={{ JSON.stringify($json.lead) }}",
        options: { timeout: 20000 },
      },
      id: "c1a0d6f2-0004-4c55-9a11-6e1f00000004",
      name: "Send to LWE CRM",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [720, -100],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 5000,
    },
    {
      parameters: {},
      id: "c1a0d6f2-0005-4c55-9a11-6e1f00000005",
      name: "Spam – not sent",
      type: "n8n-nodes-base.noOp",
      typeVersion: 1,
      position: [720, 100],
    },
  ],
  connections: {
    "Website form": { main: [[{ node: "Check lead", type: "main", index: 0 }]] },
    "Check lead": { main: [[{ node: "Genuine?", type: "main", index: 0 }]] },
    "Genuine?": { main: [[{ node: "Send to LWE CRM", type: "main", index: 0 }], [{ node: "Spam – not sent", type: "main", index: 0 }]] },
  },
  settings: { executionOrder: "v1", saveDataErrorExecution: "all", saveDataSuccessExecution: "all" },
  pinData: {},
};

writeFileSync(join(here, "lwe-genuine-leads.workflow.json"), `${JSON.stringify(workflow, null, 2)}\n`);
console.log("Wrote integrations/n8n/lwe-genuine-leads.workflow.json");
