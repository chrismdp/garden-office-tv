import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDisplayMcp } from '../server.js';

const capability = '/mcp/' + 'a'.repeat(64);

test('an actual MCP client can initialize, list, show, clear and switch night mode through the feed', { timeout: 15000 }, async t => {
  const received = [];
  const feed = http.createServer(async (req, res) => {
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks).toString() || '{}');
    received.push({ method: req.method, path: req.url, input });
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify(req.url === '/api/screen' ? {screen:'full',fullUntil:null} : req.method === 'POST' ? {id:'shown-1',kind:'text',orientation:'landscape',createdAt:1000,expiresAt:61000} : {cleared:true}));
  });
  await new Promise(resolve => feed.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => { feed.closeAllConnections(); feed.close(resolve); }));
  const server = await startDisplayMcp({ host:'127.0.0.1',port:0,mcpPath:capability,feedUrl:`http://127.0.0.1:${feed.address().port}` });
  t.after(() => server.close());
  const client = new Client({name:'tv-display-tests',version:'1.0.0'});
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}${capability}`)));
  const list = await client.listTools(); assert.deepEqual(list.tools.map(tool=>tool.name).sort(),['tv_clear','tv_screen','tv_show']);
  const shown = await client.callTool({name:'tv_show',arguments:{kind:'text',text:'The train leaves at 14:35'}});
  assert.equal(shown.isError,undefined); assert.equal(shown.structuredContent.id,'shown-1');
  const cleared = await client.callTool({name:'tv_clear',arguments:{id:'shown-1'}});
  assert.equal(cleared.structuredContent.cleared,true);
  const woken = await client.callTool({name:'tv_screen',arguments:{mode:'full'}});
  assert.equal(woken.structuredContent.screen,'full');
  assert.deepEqual(received,[{method:'POST',path:'/api/display',input:{kind:'text',text:'The train leaves at 14:35'}},{method:'DELETE',path:'/api/display',input:{id:'shown-1'}},{method:'POST',path:'/api/screen',input:{mode:'full'}}]);
});

test('capability path and browser origin block unauthorized access', { timeout: 10000 }, async t => {
  const server=await startDisplayMcp({host:'127.0.0.1',port:0,mcpPath:capability,feedUrl:'http://127.0.0.1:1'});
  t.after(()=>server.close()); const root=`http://127.0.0.1:${server.port}`;
  assert.equal((await fetch(root+'/mcp/wrong',{method:'POST',body:'{}'})).status,404);
  assert.equal((await fetch(root+capability,{method:'POST',headers:{Origin:'https://untrusted.example','Content-Type':'application/json'},body:'{}'})).status,403);
  assert.equal((await fetch(root+capability+'?leak=true',{method:'POST',body:'{}'})).status,404);
  assert.equal((await fetch(root+'/healthz')).status,200);
});

test('startup rejects an absent or guessable MCP path', async () => {
  for (const mcpPath of ['', '/mcp', '/mcp/short']) await assert.rejects(startDisplayMcp({mcpPath}),/MCP_PATH/);
});
