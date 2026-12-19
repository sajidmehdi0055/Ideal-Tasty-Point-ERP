import type { FastifyRequest } from 'fastify';

/** Client address and user agent kept with an audit row, both shortened (shared by Identity and POS routes). */
export interface RequestMeta { ip: string | null; userAgent: string | null }

export function requestMeta(request: FastifyRequest): RequestMeta {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip ? request.ip.slice(0, 100) : null,
    userAgent: typeof userAgent === 'string' && userAgent.length > 0 ? userAgent.slice(0, 300) : null,
  };
}
