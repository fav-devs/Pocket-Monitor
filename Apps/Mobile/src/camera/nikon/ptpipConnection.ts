/**
 * A PTP/IP connection to a Nikon Z body over two TCP sockets (command and event), built on a
 * plain byte socket so all framing and transaction logic stays in tested TypeScript. The native
 * side (`modules/pocket-native` PocketTcp) only moves bytes.
 *
 * Mirrors upstream OpenCine `PTPIPTransport` / `PTPIPConnection` (Apache-2.0, cb2c865): Init
 * handshake on the command channel, then the event channel; one transaction at a time; probe
 * requests on either channel are answered so the body keeps the session.
 */
import {
  encodePacket,
  initCommandRequestPayload,
  initEventRequestPayload,
  operationRequestPayload,
  parseEvent,
  parseInitCommandAck,
  parseInitFail,
  parseOperationResponse,
  PtpDataPhase,
  PtpIpPacketType,
  PtpIpStreamParser,
  PTPIP_PORT,
  startDataPayload,
  endDataPayload,
  type PtpEvent,
  type PtpIpPacket,
} from '@/core/nikon';

type Unsubscribe = () => void;

/** One TCP connection that moves bytes. */
export interface ByteSocket {
  write(bytes: Uint8Array): Promise<void>;
  onData(listener: (chunk: Uint8Array) => void): Unsubscribe;
  /** Fires once when the peer or the network closes the socket. */
  onClose(listener: (reason: string) => void): Unsubscribe;
  close(): void;
}

export type SocketFactory = (host: string, port: number, timeoutMs: number) => Promise<ByteSocket>;

export class PtpIpConnectionError extends Error {
  constructor(
    readonly code: 'initFailed' | 'timeout' | 'closed' | 'protocol',
    message: string,
    /** Init_Fail's reason, where the camera sent one. */
    readonly initReason?: 'rejectedInitiator' | 'busy' | 'unspecified' | 'unknown',
  ) {
    super(message);
    this.name = 'PtpIpConnectionError';
  }
}

export interface PtpReply {
  responseCode: number;
  parameters: number[];
  data: Uint8Array;
}

interface Pending {
  transactionId: number;
  parts: Uint8Array[];
  resolve: (r: PtpReply) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Waits for the next packet on a channel during the handshake. */
class PacketWaiter {
  private queue: PtpIpPacket[] = [];
  private waiting: ((p: PtpIpPacket) => void) | null = null;

  push(p: PtpIpPacket) {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w(p);
    } else this.queue.push(p);
  }

  next(timeoutMs: number, what: string): Promise<PtpIpPacket> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new PtpIpConnectionError('timeout', `No ${what} from the camera`));
      }, timeoutMs);
      this.waiting = (p) => {
        clearTimeout(timer);
        resolve(p);
      };
    });
  }
}

export interface PtpIpOpenOptions {
  host: string;
  port?: number;
  guid: Uint8Array;
  friendlyName: string;
  timeoutMs?: number;
}

export class PtpIpConnection {
  /** The body's Init_Command_Ack friendly name, when it sent one. */
  cameraName: string | null = null;
  private nextTransactionId = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private pending: Pending | null = null;
  private eventListeners = new Set<(e: PtpEvent) => void>();
  private closeListeners = new Set<(reason: string) => void>();
  private closed = false;
  private unsubs: Unsubscribe[] = [];
  private commandWaiter: PacketWaiter | null = new PacketWaiter();
  private eventWaiter: PacketWaiter | null = new PacketWaiter();

  private constructor(
    private readonly command: ByteSocket,
    private event: ByteSocket | null,
  ) {}

  /** Opens both channels and completes the Init handshake. */
  static async open(factory: SocketFactory, o: PtpIpOpenOptions): Promise<PtpIpConnection> {
    const timeout = o.timeoutMs ?? 8000;
    const port = o.port ?? PTPIP_PORT;
    const command = await factory(o.host, port, timeout);
    const conn = new PtpIpConnection(command, null);
    conn.attach(command, 'command');
    try {
      await command.write(encodePacket(PtpIpPacketType.initCommandRequest, initCommandRequestPayload(o.guid, o.friendlyName)));
      const ack = await conn.commandWaiter!.next(timeout, 'Init_Command_Ack');
      if (ack.type === PtpIpPacketType.initFail) {
        const fail = parseInitFail(ack.payload);
        throw new PtpIpConnectionError('initFailed', fail.reason === 'busy' ? 'The camera is busy with another app' : 'The camera refused this phone', fail.reason);
      }
      if (ack.type !== PtpIpPacketType.initCommandAck) throw new PtpIpConnectionError('protocol', `Unexpected packet ${ack.type} during Init`);
      const parsed = parseInitCommandAck(ack.payload);
      conn.cameraName = parsed.cameraName;
      const event = await factory(o.host, port, timeout);
      conn.event = event;
      conn.attach(event, 'event');
      await event.write(encodePacket(PtpIpPacketType.initEventRequest, initEventRequestPayload(parsed.connectionNumber)));
      const eventAck = await conn.eventWaiter!.next(timeout, 'Init_Event_Ack');
      if (eventAck.type !== PtpIpPacketType.initEventAck) throw new PtpIpConnectionError('initFailed', 'The camera refused the event channel');
      conn.commandWaiter = null;
      conn.eventWaiter = null;
      return conn;
    } catch (e) {
      conn.close();
      throw e;
    }
  }

  private attach(socket: ByteSocket, channel: 'command' | 'event') {
    const parser = new PtpIpStreamParser();
    this.unsubs.push(
      socket.onData((chunk) => {
        let packets: PtpIpPacket[];
        try {
          packets = parser.feed(chunk);
        } catch (e) {
          this.fail(`Bad data from the camera (${(e as Error).message})`);
          return;
        }
        for (const p of packets) this.handle(p, channel, socket);
      }),
      socket.onClose((reason) => this.fail(reason || 'The camera closed the connection')),
    );
  }

  private handle(p: PtpIpPacket, channel: 'command' | 'event', socket: ByteSocket) {
    if (p.type === PtpIpPacketType.probeRequest) {
      void socket.write(encodePacket(PtpIpPacketType.probeResponse)).catch(() => undefined);
      return;
    }
    const waiter = channel === 'command' ? this.commandWaiter : this.eventWaiter;
    if (waiter) {
      waiter.push(p);
      return;
    }
    if (channel === 'event') {
      if (p.type === PtpIpPacketType.event) {
        try {
          const e = parseEvent(p.payload);
          this.eventListeners.forEach((l) => l(e));
        } catch {
          // A short event is dropped, not fatal.
        }
      }
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    switch (p.type) {
      case PtpIpPacketType.startData:
        return;
      case PtpIpPacketType.data:
      case PtpIpPacketType.endData:
        if (p.payload.length >= 4) pending.parts.push(p.payload.subarray(4));
        return;
      case PtpIpPacketType.operationResponse: {
        const r = parseOperationResponse(p.payload);
        if (r.transactionId !== pending.transactionId) return;
        clearTimeout(pending.timer);
        this.pending = null;
        const total = pending.parts.reduce((n, b) => n + b.length, 0);
        const data = new Uint8Array(total);
        let o = 0;
        for (const b of pending.parts) {
          data.set(b, o);
          o += b.length;
        }
        pending.resolve({ responseCode: r.responseCode, parameters: r.parameters, data });
        return;
      }
      default:
        return;
    }
  }

  /** Runs one operation after any in flight. `dataOut` sends a data phase to the camera. */
  transact(operationCode: number, parameters: number[] = [], options: { dataOut?: Uint8Array; dataIn?: boolean; timeoutMs?: number } = {}): Promise<PtpReply> {
    const run = () => this.runTransaction(operationCode, parameters, options);
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private runTransaction(operationCode: number, parameters: number[], options: { dataOut?: Uint8Array; dataIn?: boolean; timeoutMs?: number }): Promise<PtpReply> {
    if (this.closed) return Promise.reject(new PtpIpConnectionError('closed', 'The camera connection is closed'));
    const transactionId = this.nextTransactionId;
    this.nextTransactionId = (this.nextTransactionId + 1) >>> 0;
    const dataPhase = options.dataOut ? PtpDataPhase.dataOut : options.dataIn ? PtpDataPhase.dataIn : PtpDataPhase.noDataOrDataIn;
    return new Promise<PtpReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.transactionId === transactionId) this.pending = null;
        reject(new PtpIpConnectionError('timeout', `The camera did not answer operation 0x${operationCode.toString(16)}`));
      }, options.timeoutMs ?? 6000);
      this.pending = { transactionId, parts: [], resolve, reject, timer };
      const packets = [encodePacket(PtpIpPacketType.operationRequest, operationRequestPayload({ dataPhase, operationCode, transactionId, parameters }))];
      if (options.dataOut) {
        packets.push(encodePacket(PtpIpPacketType.startData, startDataPayload(transactionId, options.dataOut.length)));
        packets.push(encodePacket(PtpIpPacketType.endData, endDataPayload(transactionId, options.dataOut)));
      }
      (async () => {
        for (const p of packets) await this.command.write(p);
      })().catch((e: Error) => {
        clearTimeout(timer);
        if (this.pending?.transactionId === transactionId) this.pending = null;
        reject(new PtpIpConnectionError('closed', e.message));
      });
    });
  }

  onEvent(listener: (e: PtpEvent) => void): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: (reason: string) => void): Unsubscribe {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  get isOpen() {
    return !this.closed;
  }

  private fail(reason: string) {
    if (this.closed) return;
    this.close();
    this.closeListeners.forEach((l) => l(reason));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    const p = this.pending;
    this.pending = null;
    if (p) {
      clearTimeout(p.timer);
      p.reject(new PtpIpConnectionError('closed', 'The camera connection closed'));
    }
    this.command.close();
    this.event?.close();
  }
}
