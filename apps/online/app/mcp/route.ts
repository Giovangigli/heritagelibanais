import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../chatgpt-auth';
import { resolveStudioAccess } from '../../lib/studio-access.mjs';
import { handleStudioRequest } from '../../lib/studio-api.mjs';

export const dynamic = 'force-dynamic';

const tools = [{
  name: 'run_due_mailings',
  description: 'Execute only previously approved Studio mailings due today at 10:00 Europe/Paris. Refresh recipients from their current canonical lists. Never approve new mailings or send early. Returns statuses without recipient data.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}];

export async function POST(request: Request) {
  const rpc = await request.json().catch(() => null) as {jsonrpc?: string; id?: string|number|null; method?: string; params?: {protocolVersion?: string; name?: string}} | null;
  if (!rpc || rpc.jsonrpc !== '2.0') return Response.json({jsonrpc:'2.0', id:null, error:{code:-32600,message:'Invalid request'}}, {status:400});
  const respond = (result: unknown) => Response.json({jsonrpc:'2.0',id:rpc.id??null,result});
  if (rpc.method === 'server/discover') return respond({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});
  if (rpc.method === 'initialize') return respond({protocolVersion:rpc.params?.protocolVersion??'2026-07-28',capabilities:{tools:{}},serverInfo:{name:'heritage-studio',version:'1.0.0'}});
  if (rpc.method === 'notifications/initialized') return new Response(null,{status:202});
  if (rpc.method === 'tools/list') return respond({tools});
  if (rpc.method === 'tools/call' && rpc.params?.name === 'run_due_mailings') {
    const user = await getChatGPTUser();
    if (!user || resolveStudioAccess(env, user)?.role !== 'owner') return respond({content:[{type:'text',text:'Forbidden'}],isError:true});
    const url = new URL('/api/mailing/run-approved', request.url);
    const internal = new Request(url, {method:'POST',headers:{origin:url.origin,'Content-Type':'application/json'},body:'{}'});
    const response = await handleStudioRequest(internal, env, user);
    const result = await response.json();
    return respond({content:[{type:'text',text:JSON.stringify(result)}],isError:!response.ok});
  }
  return Response.json({jsonrpc:'2.0',id:rpc.id??null,error:{code:-32601,message:'Method not found'}});
}
