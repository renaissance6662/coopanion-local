/** Title-bar version text. No network requests are made. */
import { APP_VERSION } from '../app-version.ts';

export function mountRelease(doc: Document, container: Element, signal: AbortSignal): void {
  void signal;
  const version = doc.createElement('span');
  version.className = 'companion-version';
  version.textContent = `v${APP_VERSION}`;
  container.appendChild(version);
}
