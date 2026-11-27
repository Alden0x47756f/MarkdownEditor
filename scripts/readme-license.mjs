import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Some distributed packages include their complete MIT notice in the README.
export function readmeLicense(directory) {
  const path = join(directory, 'README.md');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const section = text.match(/^#{1,4}[ \t]+licen[cs]e[ \t]*\r?$/im);
  const tail = text.slice(section?.index ?? text.length).split(/\r?\n(?=#{1,4} )/)[0].trim();
  if (!/Copyright/i.test(tail) || !tail.includes('Permission is hereby granted') || !tail.includes('THE SOFTWARE IS PROVIDED')) {
    throw new Error('Missing third-party license in ' + directory);
  }
  return tail;
}
