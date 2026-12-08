import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fixtureMcp } from './fixtures.js';

await fixtureMcp().connect(new StdioServerTransport());
