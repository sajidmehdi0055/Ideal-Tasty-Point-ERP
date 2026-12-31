import { createServer, type Socket } from 'node:net';

/**
 * A server that speaks just enough of the PostgreSQL protocol to lose a connection at an exact moment, which a real server
 * does only by chance. `die` names the statement at which the first connection is lost ('ready' = as soon as it is open);
 * `answered` = the statement is answered first and the server's last message comes in the same packet as that answer.
 * Every later connection works, unless `always`.
 */
export interface Death { at: string; answered: boolean; always?: boolean }

export interface DyingPostgres {
  connectionString: string;
  /** The statements each connection received, in order. */
  statements: string[][];
  close(): Promise<void>;
}

const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const text = (value: string) => Buffer.from(`${value}\0`, 'utf8');
const READY = message('Z', Buffer.from('I'));
const HELLO = Buffer.concat([message('R', Buffer.alloc(4)), READY]);
const DONE = Buffer.concat([message('C', text('OK')), READY]);
const FAILED = Buffer.concat([message('E', Buffer.concat([text('SERROR'), text('C22012'), text('Mplanned fault'), Buffer.from([0])])), READY]);
const TERMINATED = message('E', Buffer.concat([
  text('SFATAL'), text('C57P01'), text('Mterminating connection due to administrator command'), Buffer.from([0]),
]));

export async function dyingPostgres(death: Death): Promise<DyingPostgres> {
  const statements: string[][] = [];
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => socket.destroy());
    const mine: string[] = [];
    const mortal = statements.length === 0 || death.always === true;
    statements.push(mine);
    let started = false;
    let rest: Buffer = Buffer.alloc(0);
    const reply = (at: string, answer: Buffer) => {
      if (!mortal || at !== death.at) socket.write(answer);
      else socket.end(death.answered ? Buffer.concat([answer, TERMINATED]) : TERMINATED);
    };
    socket.on('data', chunk => {
      rest = Buffer.concat([rest, chunk]);
      for (;;) {
        const offset = started ? 1 : 0;
        if (rest.length < offset + 4) return;
        const size = offset + rest.readInt32BE(offset);
        if (rest.length < size) return;
        const packet = rest.subarray(0, size);
        rest = rest.subarray(size);
        if (!started) {
          started = true;
          reply('ready', HELLO);
        } else if (packet[0] === 'Q'.charCodeAt(0)) {
          const sql = packet.subarray(5, size - 1).toString('utf8');
          mine.push(sql);
          reply(sql, sql === 'FAIL' ? FAILED : DONE);
        }
      }
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    connectionString: `postgresql://test@127.0.0.1:${port}/test`,
    statements,
    close: () => new Promise(done => {
      server.close(() => done());
      for (const socket of sockets) socket.destroy();
    }),
  };
}
