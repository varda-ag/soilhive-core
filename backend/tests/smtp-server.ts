import net from 'net';

type Command = 'CONNECT' | 'STARTTLS' | 'AUTH' | 'MAIL' | 'RCPT' | 'DATA';

export interface SmtpServer {
  port: number;
  /** Answers given instead of the usual ones, e.g. `{ RCPT: '550 No such user' }`. Can be changed between emails. */
  answers: Partial<Record<Command, string>>;
  /** Every email taken: its envelope and raw content. */
  emails: Array<{ from: string; to: string[]; content: string }>;
  connections: number;
  /** What each AUTH PLAIN sent, decoded. */
  credentials: string[];
  close: () => Promise<void>;
}

/** A mail server that takes everything, unless told what to answer: enough of SMTP to be a real peer for nodemailer. */
export const startSmtpServer = async (answers: SmtpServer['answers'] = {}): Promise<SmtpServer> => {
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    smtp.connections += 1;
    let email = { from: '', to: [] as string[], content: '' };
    let buffer = '';
    let inData = false;
    const reply = (text: string) => socket.write(`${text}\r\n`);
    const onCommand = (line: string) => {
      const command = line.slice(0, 4).toUpperCase();
      if (command === 'EHLO') return reply('250-test\r\n250 AUTH PLAIN');
      // It has no TLS, so it can't say yes
      if (command === 'STAR') return reply(smtp.answers.STARTTLS ?? '502 5.5.1 Not implemented');
      if (command === 'AUTH') {
        smtp.credentials.push(Buffer.from(line.split(' ')[2] ?? '', 'base64').toString());
        return reply(smtp.answers.AUTH ?? '235 Signed in');
      }
      if (command === 'MAIL') {
        email = { from: line.match(/<(.*)>/)![1]!, to: [], content: '' };
        return reply(smtp.answers.MAIL ?? '250 OK');
      }
      if (command === 'RCPT') {
        email.to.push(line.match(/<(.*)>/)![1]!);
        return reply(smtp.answers.RCPT ?? '250 OK');
      }
      if (command === 'DATA') {
        inData = true;
        return reply('354 Go ahead');
      }
      return reply(command === 'QUIT' ? '221 Bye' : '250 OK');
    };
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      while (true) {
        const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end === -1) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          if (!smtp.answers.DATA) smtp.emails.push({ ...email, content: text });
          reply(smtp.answers.DATA ?? '250 Taken');
        } else {
          onCommand(text);
        }
      }
    });
    reply(smtp.answers.CONNECT ?? '220 test ESMTP');
  });
  const smtp: SmtpServer = {
    port: 0,
    answers,
    emails: [],
    connections: 0,
    credentials: [],
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve());
        sockets.forEach(socket => socket.destroy());
      }),
  };
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  smtp.port = (server.address() as net.AddressInfo).port;
  return smtp;
};

/** Sets this deployment up to send email through the server, which has no TLS. Undone by the shared beforeEach. */
export const useSmtpServer = (server: SmtpServer): void => {
  process.env.APP_BASE_URL = 'https://staging.example.org';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(server.port);
  process.env.SMTP_REQUIRE_TLS = 'false';
  process.env.SMTP_FROM = 'SoilHive <no-reply@example.org>';
};
