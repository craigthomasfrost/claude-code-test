const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const {
  StdioServerTransport,
} = require("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = require("zod");

// --- Zendesk API helpers ---

const ZENDESK_SUBDOMAIN = process.env.ZENDESK_SUBDOMAIN;
const ZENDESK_EMAIL = process.env.ZENDESK_EMAIL;
const ZENDESK_API_TOKEN = process.env.ZENDESK_API_TOKEN;

function zendeskHeaders() {
  const token = Buffer.from(
    `${ZENDESK_EMAIL}/token:${ZENDESK_API_TOKEN}`
  ).toString("base64");
  return {
    Authorization: `Basic ${token}`,
    "Content-Type": "application/json",
  };
}

function zendeskUrl(path) {
  return `https://${ZENDESK_SUBDOMAIN}.zendesk.com/api/v2${path}`;
}

async function zendeskGet(path) {
  const res = await fetch(zendeskUrl(path), { headers: zendeskHeaders() });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Zendesk API ${res.status}: ${body}`);
  }
  return res.json();
}

// --- MCP Server ---

const server = new McpServer({
  name: "zendesk",
  version: "1.0.0",
});

// Tool 1: Search tickets
server.tool(
  "search_tickets",
  "Search Zendesk tickets. Uses Zendesk search syntax. Example queries: 'type:ticket dark mode', 'type:ticket status:open created>2025-01-01'",
  {
    query: z.string().describe("Zendesk search query (e.g. 'dark mode')"),
    max_results: z
      .number()
      .optional()
      .default(20)
      .describe("Max results to return (default 20, max 100)"),
  },
  async ({ query, max_results }) => {
    const limit = Math.min(max_results ?? 20, 100);
    const searchQuery = query.includes("type:") ? query : `type:ticket ${query}`;
    const data = await zendeskGet(
      `/search.json?query=${encodeURIComponent(searchQuery)}&per_page=${limit}`
    );

    const tickets = (data.results || []).map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      created_at: t.created_at,
      updated_at: t.updated_at,
      tags: t.tags,
      description: t.description?.substring(0, 300),
    }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { count: data.count, tickets },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool 2: Get a single ticket with its comments
server.tool(
  "get_ticket",
  "Get a Zendesk ticket by ID, including all comments/replies",
  {
    ticket_id: z.number().describe("The Zendesk ticket ID"),
  },
  async ({ ticket_id }) => {
    const [ticketData, commentsData] = await Promise.all([
      zendeskGet(`/tickets/${ticket_id}.json`),
      zendeskGet(`/tickets/${ticket_id}/comments.json`),
    ]);

    const ticket = ticketData.ticket;
    const comments = (commentsData.comments || []).map((c) => ({
      id: c.id,
      author_id: c.author_id,
      body: c.body,
      public: c.public,
      created_at: c.created_at,
    }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              id: ticket.id,
              subject: ticket.subject,
              status: ticket.status,
              priority: ticket.priority,
              tags: ticket.tags,
              created_at: ticket.created_at,
              updated_at: ticket.updated_at,
              comments,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool 3: List recent tickets
server.tool(
  "list_recent_tickets",
  "List recently updated Zendesk tickets",
  {
    status: z
      .enum(["new", "open", "pending", "hold", "solved", "closed"])
      .optional()
      .describe("Filter by ticket status"),
    limit: z
      .number()
      .optional()
      .default(20)
      .describe("Number of tickets to return (default 20, max 100)"),
  },
  async ({ status, limit }) => {
    const perPage = Math.min(limit ?? 20, 100);
    let path = `/tickets/recent.json?per_page=${perPage}`;
    if (status) {
      // Use search to filter by status
      const data = await zendeskGet(
        `/search.json?query=${encodeURIComponent(`type:ticket status:${status}`)}&per_page=${perPage}&sort_by=updated_at&sort_order=desc`
      );
      const tickets = (data.results || []).map((t) => ({
        id: t.id,
        subject: t.subject,
        status: t.status,
        priority: t.priority,
        created_at: t.created_at,
        updated_at: t.updated_at,
        tags: t.tags,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ count: data.count, tickets }, null, 2) }],
      };
    }

    const data = await zendeskGet(path);
    const tickets = (data.tickets || []).map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      created_at: t.created_at,
      updated_at: t.updated_at,
      tags: t.tags,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify({ count: tickets.length, tickets }, null, 2) }],
    };
  }
);

// Start
async function main() {
  if (!ZENDESK_SUBDOMAIN || !ZENDESK_EMAIL || !ZENDESK_API_TOKEN) {
    console.error(
      "Missing required env vars: ZENDESK_SUBDOMAIN, ZENDESK_EMAIL, ZENDESK_API_TOKEN"
    );
    process.exit(1);
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
