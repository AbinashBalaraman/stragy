/** Keep the fixed app chrome in place even in browsers where scrollIntoView()
 * moves every ancestor, including an overflow-hidden body. */
export function revealChartResult(element:HTMLElement|null) {
  if(!element)return;
  const pane=element.closest<HTMLElement>('.research-thread,.chart-dialog');
  if(!pane){element.scrollIntoView?.({block:'nearest'});return;}
  // A mobile picker or a previous answer can displace the app viewport. Only
  // restore the fixed conversation shell; dialogs must preserve page position.
  const page=element.ownerDocument.scrollingElement;
  if(pane.matches('.research-thread')&&page?.scrollTop)page.scrollTop=0;
  const offset=pane.matches('.chart-dialog')?68:16;
  pane.scrollTop+=element.getBoundingClientRect().top-pane.getBoundingClientRect().top-offset;
}
