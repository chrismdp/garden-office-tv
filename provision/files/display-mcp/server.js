import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const MAX_BODY = 64 * 1024; // Matches the local feed's JSON body limit.
const json = (res, status, value) => {
  res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
  res.end(JSON.stringify(value));
};

function toolsFor(feedUrl) {
  const server = new McpServer({ name:'TV Display', version:'1.0.0' });
  const callFeed = async (method, input, route = '/api/display') => {
    const response = await fetch(`${feedUrl}${route}`, {
      method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(input), signal:AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `The TV feed returned ${response.status}`);
    return data;
  };
  const responseFor = async action => {
    try {
      const data = await action();
      // Return useful confirmation without putting an image's data URL back into the model's context.
      const { image_url, ...summary } = data;
      return { content:[{type:'text',text:JSON.stringify(summary)}], structuredContent:summary };
    } catch (error) {
      return { isError:true, content:[{type:'text',text:`Could not update the TV display: ${error.message}`} ] };
    }
  };
  server.registerTool('tv_show', {
    title:'Show on the TV',
    description:'Show large, concise readable text, an image or an alert on the Garden Office TV. Content normally stays for 60 seconds and fades away. A new item replaces the previous one. Portrait uses the two right tiles; landscape uses all four. Images with auto orientation use their natural shape. During the door-camera view the item moves into picture-in-picture. For a drawing or diagram, supply a self-contained SVG image as an encoded data:image/svg+xml URL. Supply plain text, never HTML.',
    inputSchema:{
      kind:z.enum(['text','image','alert']).optional().describe('text for a readable answer, image for a picture or diagram, alert for a notice'),
      title:z.string().optional().describe('A short heading'),
      text:z.string().optional().describe('The words to show, kept concise enough to read across the room'),
      image_url:z.string().optional().describe('Required for image: HTTP(S) image URL, or data:image/png, jpeg, webp or svg+xml URL'),
      orientation:z.enum(['auto','portrait','landscape']).optional().describe('Default: landscape text, portrait alerts, automatic image shape'),
      tone:z.enum(['info','success','warning','urgent']).optional(),
      duration_seconds:z.number().positive().finite().optional().describe('How long to show the item; defaults to 60 seconds'),
    },
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  }, input => responseFor(() => callFeed('POST',input)));
  server.registerTool('tv_clear', {
    title:'Clear the TV display',
    description:'Fade out content shown by tv_show and return to the dashboard. With an id, only clear that specific item, so a newer item is preserved.',
    inputSchema:{id:z.string().optional().describe('Optional item id returned by tv_show')},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  }, input => responseFor(() => callFeed('DELETE',input)));
  server.registerTool('tv_screen', {
    title:'Switch the TV between night mode and the full screen',
    description:'From 20:00 to 07:00 the Garden Office TV shows only a dim clock (night mode), so it can stay on all night. Use full when asked to turn the screen or the TV back on, wake it, or show the dashboard, for example when working late: the full screen stays for 3 hours, then night mode comes back (ask again for 3 more). Use night when asked for night mode, just the clock, or to turn the screen off or down: night mode stays until 07:00. Use auto to go back to the usual times.',
    inputSchema:{ mode:z.enum(['full','night','auto']).describe('full: the whole dashboard; night: the dim clock alone; auto: the usual times') },
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  }, input => responseFor(() => callFeed('POST',input,'/api/screen')));
  return server;
}

export async function startDisplayMcp({
  host=process.env.MCP_HOST ?? '127.0.0.1', port=Number(process.env.MCP_PORT ?? 4181),
  mcpPath=process.env.MCP_PATH ?? '', feedUrl=process.env.FEED_URL ?? 'http://127.0.0.1:4180',
}={}) {
  if (!/^\/mcp\/[a-f0-9]{32,128}$/.test(mcpPath)) throw new Error('MCP_PATH must be /mcp/ followed by at least 32 random hexadecimal characters');
  const target = new URL(feedUrl);
  if (target.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(target.hostname)) throw new Error('FEED_URL must point to the loopback TV feed');
  feedUrl=target.origin;
  const active = new Set();
  const listener=http.createServer(async (req,res) => {
    if (req.url === '/healthz' && req.method === 'GET') return json(res,200,{ok:true});
    // The unguessable path is the local network credential. It is never included in logs or tool schemas.
    if (req.url !== mcpPath) return json(res,404,{error:'not found'});
    if (req.headers.origin || req.headers['sec-fetch-site']) return json(res,403,{error:'browser requests are not accepted'});
    if (req.method !== 'POST') { res.setHeader('Allow','POST'); return json(res,405,{error:'method not allowed'}); }
    let body;
    try {
      const chunks=[]; let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>MAX_BODY) return json(res,413,{error:'request body is too large'});
        chunks.push(chunk);
      }
      body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return json(res,400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}}); }
    const server=toolsFor(feedUrl);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    const connection={server,transport}; active.add(connection);
    res.on('close',() => { active.delete(connection); server.close().catch(()=>{}); });
    try { await server.connect(transport); await transport.handleRequest(req,res,body); }
    catch { if (!res.headersSent) json(res,500,{jsonrpc:'2.0',id:body?.id ?? null,error:{code:-32603,message:'The display request failed'}}); }
  });
  await new Promise((resolve,reject) => { listener.once('error',reject); listener.listen(port,host,resolve); });
  return {
    port:listener.address().port,
    async close() {
      await Promise.all([...active].map(({server})=>server.close().catch(()=>{})));
      const done=new Promise(resolve=>listener.close(resolve)); listener.closeAllConnections(); await done;
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const server=await startDisplayMcp();
  console.log(`TV display MCP listening on ${process.env.MCP_HOST ?? '127.0.0.1'}:${server.port}`);
  const stop=() => server.close().then(()=>process.exit(0),()=>process.exit(1));
  process.on('SIGTERM',stop); process.on('SIGINT',stop);
}
