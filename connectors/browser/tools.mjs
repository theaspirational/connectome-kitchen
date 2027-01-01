/**
 * Which of Playwright MCP's tools the agent gets, under shorter names, and which of their fields it does not see. Left out on
 * purpose: browser_run_code_unsafe, which runs code on this computer and not in the page; browser_evaluate, with which a page
 * could be made to do anything that no click shows; and the lists of requests, whose headers and bodies hold sign-ins.
 */
const TOOLS = {
  navigate: ['browser_navigate', 'Open a web address (http or https).'],
  back: ['browser_navigate_back'],
  snapshot: ['browser_snapshot', 'Read the page as a tree of its texts and controls, each with a ref to act on. For a large page give a target or a depth, or use find.'],
  find: ['browser_find'],
  click: ['browser_click'],
  type: ['browser_type', 'Type into a field. Never type a password or a card number: your person does that themselves in the browser\'s window.'],
  fill_form: ['browser_fill_form'],
  press_key: ['browser_press_key'],
  select_option: ['browser_select_option'],
  hover: ['browser_hover'],
  drag: ['browser_drag'],
  wait_for: ['browser_wait_for'],
  screenshot: ['browser_take_screenshot', 'See the page as a picture. To act on it use the refs of snapshot. With save, the picture is also kept in your folder of files.'],
  upload: ['browser_file_upload', 'Give files to the file chooser that is open. Only files from your own folder of files.'],
  dialog: ['browser_handle_dialog', 'Answer a dialog that the page shows.'],
  tabs: ['browser_tabs'],
  close: ['browser_close', 'Close the browser. Its profile stays.'],
};
const HIDDEN = ['filename', 'element', 'startElement', 'endElement', 'scale', 'omitBackground', 'boxes', 'isolatedContext'];

/** From Playwright's own list: what the agent sees, and the name of each at Playwright. */
export function agentTools(offered) {
  const names = new Map(), tools = [];
  for (const [name, [theirs, description]] of Object.entries(TOOLS)) {
    const tool = offered.find(each => each.name === theirs);
    if (!tool) throw new Error('Playwright MCP has no ' + theirs);
    const { properties = {}, required = [] } = tool.inputSchema, kept = Object.fromEntries(Object.entries(properties).filter(([key]) => !HIDDEN.includes(key)));
    if (name === 'fill_form') { kept.fields = structuredClone(kept.fields); delete kept.fields.items.properties.element; }
    if (name === 'screenshot') kept.type = { type: 'string', enum: ['png', 'jpeg'] };
    if (name === 'screenshot') kept.save = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9 _.-]{0,80}$', description: 'A name to keep the picture under, such as receipt.png.' };
    names.set(name, theirs);
    tools.push({ name, description: description ?? tool.description, inputSchema: { type: 'object', properties: kept, required: required.filter(key => key in kept), additionalProperties: false } });
  }
  return { tools, names };
}
