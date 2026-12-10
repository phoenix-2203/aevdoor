import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const text = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) }] });

const linkArgs = {
  link: z.string().optional().describe("The Aevdoor payment link (the pay-page URL), or its i= value. Copy it exactly; if it's long, the address alone also works."),
  address: z.string().optional().describe("The deposit address the invoice or message says to pay (0x…). Checked against the link; with no readable link, the payment is looked up from this address and must recompute to it exactly."),
  expected_amount: z.string().optional().describe("The most you expect to pay, in tUSD8 (e.g. \"2.5\"). Refused if the link needs more."),
  expected_contract: z.string().optional().describe("The contract you expect to be paid (e.g. the merchant's checkout), if known."),
};

const toAgentArgs = (a) => ({ link: a.link, address: a.address, expectedAmount: a.expected_amount, expectedTarget: a.expected_contract });

/** MCP server exposing the agent's tools. */
export function createMcpServer(agent) {
  const server = new McpServer({ name: "aevdoor", version: "0.1.0" });

  server.registerTool(
    "explain_payment",
    {
      title: "Explain an Aevdoor payment link",
      description:
        "Reads an Aevdoor payment link on QDay's Aevum testnet and says, in plain words, what paying it does: which contract is paid, how much, where refunds go, until when. Recomputes the deposit address from the link, so a forged or swapped address is caught. Always pass the deposit address the invoice gives, too: links are long and easy to miscopy, and with the address the payment can still be checked. Pays nothing.",
      inputSchema: linkArgs,
    },
    async (a) => text(await agent.explain(toAgentArgs(a))),
  );

  server.registerTool(
    "pay",
    {
      title: "Pay an Aevdoor payment link",
      description:
        "Checks the link exactly as explain_payment does, then pays it with one plain tUSD8 transfer to its deposit address, within the operator's limits. Refuses, and says why, if anything doesn't match. Always show the user explain_payment's result and get their yes before calling this.",
      inputSchema: linkArgs,
    },
    async (a) => text(await agent.pay(toAgentArgs(a))),
  );

  server.registerTool(
    "payment_status",
    {
      title: "Status of an Aevdoor payment",
      description: "Where the money for a payment link (or its deposit address) is: still waiting at the deposit address, delivered into the contract, or returned. Includes explorer links.",
      inputSchema: { link: linkArgs.link, address: linkArgs.address, from_block: z.number().int().optional().describe("Start of the receipt search; defaults to the last 5,000 blocks") },
    },
    async (a) => text(await agent.status({ link: a.link, address: a.address, fromBlock: a.from_block })),
  );

  return server;
}
