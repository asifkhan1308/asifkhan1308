// Answers the Claude connection's tool calls from the desktop shell.

import { toast } from '../ui/bits';
import type { ConnectBridge } from '../platform/desktop';
import { runTool, toolList } from './tools';

export function startConnect(bridge: ConnectBridge) {
  bridge.onCall(({ id, name, args }) => {
    void runTool(name, args, {
      callId: id,
      bridge,
      tell: (text, undo) => void toast(text, 'info', undo && { label: 'Undo', run: undo }),
    }).then((result) => bridge.reply(id, result));
  });
  void bridge.ready(toolList());
}
