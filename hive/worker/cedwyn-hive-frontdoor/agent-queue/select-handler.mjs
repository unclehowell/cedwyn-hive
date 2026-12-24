// Shape-only qualification; this is not an active Worker patch.
export function withPrivateQueue(incumbent, queue) {
 if(typeof incumbent?.fetch!=='function'||typeof queue?.fetch!=='function') throw new Error('The incumbent default export is not a compatible fetch handler');
 return {...incumbent, fetch(request,env,ctx) {
  const url=new URL(request.url);
  if(url.protocol==='https:' && url.hostname==='bucklerfamily.estate' && !url.port &&
    (url.pathname==='/agent-queue/mcp'||url.pathname==='/agent-queue/signal')) {
   if(env.ESTATE_QUEUE_ENABLED!=='true')return new Response(null,{status:404,headers:{'cache-control':'private, no-store'}});
   return queue.fetch(request,env,ctx);
  }
  return incumbent.fetch(request,env,ctx);
 }};
}
