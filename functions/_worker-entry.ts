import { handleEdgeRequest } from './_edge-app';
import { type CFEnv } from './_types';

export default {
  async fetch(request: Request, env: CFEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/callback')) {
      return handleEdgeRequest(request, env);
    }
    const assetsBinding = env.ASSETS || (env as any).Assets;
    if (assetsBinding && typeof assetsBinding.fetch === 'function') {
      return assetsBinding.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  },
};
