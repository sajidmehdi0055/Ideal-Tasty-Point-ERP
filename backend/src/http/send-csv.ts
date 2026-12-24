import type { FastifyReply } from 'fastify';

/** A CSV file as a download (UTF-8, the file name from the service): one reply for every export route. */
export const sendCsv = (reply: FastifyReply, csv: { filename: string; body: string }) =>
  reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
