import * as readline from 'readline';
import type { MatrixRoom, MatrixEvent } from '../types';

export const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

export function ask(prompt: string): Promise<string> {
  return new Promise((resolve) => rl.question(prompt, resolve));
}

export function header(title: string): void {
  const width = 60;
  const bar = '─'.repeat(width);
  const pad = Math.max(0, width - title.length);
  const lp = ' '.repeat(Math.floor(pad / 2));
  const rp = ' '.repeat(pad - Math.floor(pad / 2));
  console.log(`\n╭${bar}╮`);
  console.log(`│${lp}${title}${rp}│`);
  console.log(`╰${bar}╯`);
}

export function printRoom(room: MatrixRoom, active: boolean): void {
  console.log(`  ${active ? '▶' : ' '} ${room.name}`);
  console.log(`      ${room.roomId}`);
}

export function printMessage(event: MatrixEvent): void {
  const body = (event.content as { body?: string }).body ?? '<no body>';
  const ts = new Date(event.origin_server_ts).toLocaleString();
  const edited = (event.content as { 'm.new_content'?: unknown })['m.new_content']
    ? ' (edited)'
    : '';
  console.log(`  [${ts}] ${event.sender}${edited}`);
  console.log(`    ${body}`);
}
