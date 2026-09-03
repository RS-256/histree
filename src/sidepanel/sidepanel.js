// ============================================================
// histree - side panel script
// Vertical layout: linear paths go downward, branches spread horizontally.
// ============================================================

let activeTabId = null

const treeContainer = document.getElementById( "treeContainer" )
const emptyState = document.getElementById( "emptyState" )
const tabLabel = document.getElementById( "tabLabel" )
const tooltip = document.getElementById( "tooltip" )
const tooltipTitle = document.getElementById( "tooltipTitle" )
const tooltipUrl = document.getElementById( "tooltipUrl" )
const contextMenu = document.getElementById( "contextMenu" )
const deleteSubtreeButton = document.getElementById( "deleteSubtreeButton" )

let contextNodeId = null
let currentTree = null // Last rendered tree, reused by the image export.

// Layout constants.
const NODE_R = 16 // Node radius for the 32px circle.
const SLOT_W = 52 // Horizontal width for one leaf node.
const LEVEL_H = 60 // Vertical distance between levels.
const PAD = 20 // Canvas padding.
const TAIL_LEN = 26 // Length of the dotted child-tab branch tail.
const SVG_NS = "http://www.w3.org/2000/svg"

// ---- Favicon Lookup (MV3 _favicon API) ----
function faviconUrl( pageUrl ) {
  const u = new URL( chrome.runtime.getURL( "/_favicon/" ) )
  u.searchParams.set( "pageUrl", pageUrl )
  u.searchParams.set( "size", "32" )
  return u.toString()
}

// ---- Layout Calculation ----
// Calculate each subtree's required width and center parents over their children.
function layoutTree( tree ) {
  const pos = {} // nodeId -> {x, y, depth}
  let maxDepth = 0

  function subtreeWidth( id ) {
    const n = tree.nodes[ id ]
    if ( ! n.children.length ) return SLOT_W
    return n.children.reduce( ( sum, c ) => sum + subtreeWidth( c ), 0 )
  }

  function assign( id, left, depth ) {
    const n = tree.nodes[ id ]
    maxDepth = Math.max( maxDepth, depth )
    const w = subtreeWidth( id )

    if ( ! n.children.length ) {
      pos[ id ] = { x: left + w / 2, depth }
      return
    }
    let cursor = left
    for ( const c of n.children ) {
      const cw = subtreeWidth( c )
      assign( c, cursor, depth + 1 )
      cursor += cw
    }
    const first = pos[ n.children[ 0 ] ].x
    const last = pos[ n.children[ n.children.length - 1 ] ].x
    pos[ id ] = { x: ( first + last ) / 2, depth }
  }

  assign( tree.rootId, 0, 0 )

  const width = subtreeWidth( tree.rootId ) + PAD * 2
  const height = ( maxDepth + 1 ) * LEVEL_H + PAD * 2
  for ( const id in pos ) {
    pos[ id ].x += PAD
    pos[ id ].y = pos[ id ].depth * LEVEL_H + PAD + NODE_R
  }
  return { pos, width, height }
}

// ---- Tree Rendering ----
async function refresh() {
  if ( activeTabId == null ) return
  hideContextMenu()

  const [ { tree }, tab ] = await Promise.all( [
    chrome.runtime.sendMessage( { type: "getTree", tabId: activeTabId } ),
    chrome.tabs.get( activeTabId ).catch( () => null )
  ] )

  tabLabel.textContent = tab ? tab.title || tab.url || "" : ""
  treeContainer.querySelectorAll( ".tree-canvas" ).forEach( ( el ) => el.remove() )
  currentTree = tree || null

  if ( ! tree || ! tree.rootId || ! tree.nodes[ tree.rootId ] ) {
    emptyState.hidden = false
    return
  }
  emptyState.hidden = true

  const { pos, width, height } = layoutTree( tree )
  const root = tree.nodes[ tree.rootId ]
  const inherited = !! root.inheritedFrom
  const topExtra = inherited ? 34 : 0
  const canvasH = height + topExtra + TAIL_LEN

  const canvas = document.createElement( "div" )
  canvas.className = "tree-canvas"
  canvas.style.width = `${ width }px`
  canvas.style.height = `${ canvasH }px`

  // ---- SVG: Connector Line Layer ----
  const svg = document.createElementNS( SVG_NS, "svg" )
  svg.setAttribute( "width", width )
  svg.setAttribute( "height", canvasH )
  svg.classList.add( "edges" )

  function line( x1, y1, x2, y2, cls ) {
    const l = document.createElementNS( SVG_NS, "line" )
    l.setAttribute( "x1", x1 )
    l.setAttribute( "y1", y1 )
    l.setAttribute( "x2", x2 )
    l.setAttribute( "y2", y2 )
    l.setAttribute( "class", cls )
    svg.appendChild( l )
  }

  for ( const id in pos ) {
    const n = tree.nodes[ id ]
    const p = pos[ id ]
    const py = p.y + topExtra

    // Parent-to-child connector lines.
    for ( const cid of n.children ) {
      const c = pos[ cid ]
      const child = tree.nodes[ cid ]
      const cls = child.spawnedTabId != null ? "edge edge-spawn" : "edge"
      line( p.x, py + NODE_R, c.x, c.y + topExtra - NODE_R, cls )
    }

    // Child tab branch node: dotted line fading downward.
    if ( n.spawnedTabId != null ) {
      line( p.x, py + NODE_R, p.x, py + NODE_R + TAIL_LEN, "edge edge-spawn edge-fade-down" )
    }
  }

  // Root inherited from a parent tab: dotted line coming down from above.
  if ( inherited ) {
    const rp = pos[ tree.rootId ]
    line( rp.x, 6, rp.x, rp.y + topExtra - NODE_R, "edge edge-spawn edge-fade-up" )
  }

  canvas.appendChild( svg )

  // ---- Node Layer ----
  for ( const id in pos ) {
    const n = tree.nodes[ id ]
    const p = pos[ id ]

    const btn = document.createElement( "button" )
    btn.className = "node"
    btn.style.left = `${ p.x - NODE_R }px`
    btn.style.top = `${ p.y + topExtra - NODE_R }px`
    if ( id === tree.currentNodeId ) btn.classList.add( "current" )
    if ( n.spawnedTabId != null ) btn.classList.add( "spawned" )

    const img = document.createElement( "img" )
    img.src = faviconUrl( n.url )
    img.alt = ""
    btn.appendChild( img )

    btn.addEventListener( "mouseenter", ( e ) => showTooltip( e, n ) )
    btn.addEventListener( "mousemove", moveTooltip )
    btn.addEventListener( "mouseleave", hideTooltip )
    btn.addEventListener( "click", () => onNodeClick( n ) )
    btn.addEventListener( "contextmenu", ( e ) => showContextMenu( e, n ) )

    canvas.appendChild( btn )
  }

  // "From parent tab" label.
  if ( inherited ) {
    const rp = pos[ tree.rootId ]
    const label = document.createElement( "button" )
    label.className = "inherit-label"
    label.textContent = "From parent tab"
    label.title = "Click to switch to the parent tab"
    label.style.left = `${ rp.x + 8 }px`
    label.style.top = `4px`
    label.addEventListener( "click", () => {
      chrome.tabs.update( root.inheritedFrom.tabId, { active: true } ).catch( () => {} )
    } )
    canvas.appendChild( label )
  }

  treeContainer.appendChild( canvas )

  // Bring the current node into view.
  const cur = canvas.querySelector( ".node.current" )
  if ( cur ) cur.scrollIntoView( { block: "nearest", inline: "center" } )
}

function onNodeClick( node ) {
  hideTooltip()
  hideContextMenu()
  if ( node.spawnedTabId != null ) {
    // Child tab branch node: activate that child tab.
    chrome.tabs.update( node.spawnedTabId, { active: true } ).catch( () => {
      // If the child tab has already closed, perform a regular jump.
      chrome.runtime.sendMessage( {
        type: "jumpToNode",
        tabId: activeTabId,
        nodeId: node.id
      } )
    } )
  } else {
    chrome.runtime.sendMessage( {
      type: "jumpToNode",
      tabId: activeTabId,
      nodeId: node.id
    } )
  }
}

// ---- Context Menu ----
// `node` is null when the menu is opened on empty canvas space: only the
// whole-tree items are shown then.
function showContextMenu( e, node ) {
  e.preventDefault()
  e.stopPropagation()
  hideTooltip()

  contextNodeId = node ? node.id : null
  for ( const el of contextMenu.querySelectorAll( "[data-node-only]" ) ) {
    el.hidden = ! node
  }
  if ( node ) deleteSubtreeButton.disabled = ! node.children.length
  contextMenu.hidden = false

  const rect = contextMenu.getBoundingClientRect()
  const pad = 6
  let x = e.clientX
  let y = e.clientY
  if ( x + rect.width > window.innerWidth - pad ) x = window.innerWidth - rect.width - pad
  if ( y + rect.height > window.innerHeight - pad ) y = window.innerHeight - rect.height - pad
  contextMenu.style.left = `${ Math.max( pad, x ) }px`
  contextMenu.style.top = `${ Math.max( pad, y ) }px`
}

function hideContextMenu() {
  contextMenu.hidden = true
  contextNodeId = null
}

async function deleteContextSubtree() {
  if ( ! contextNodeId || activeTabId == null ) return
  const nodeId = contextNodeId
  hideContextMenu()
  await chrome.runtime.sendMessage( {
    type: "deleteSubtreeBelow",
    tabId: activeTabId,
    nodeId
  } )
  refresh()
}

// ---- Tooltip ----
function showTooltip( e, node ) {
  tooltipTitle.textContent = node.title || node.url
  tooltipUrl.textContent = node.url
  tooltip.hidden = false
  moveTooltip( e )
}
function moveTooltip( e ) {
  const pad = 12
  let x = e.clientX + pad
  let y = e.clientY + pad
  const rect = tooltip.getBoundingClientRect()
  if ( x + rect.width > window.innerWidth - 4 ) x = e.clientX - rect.width - pad
  if ( y + rect.height > window.innerHeight - 4 ) y = e.clientY - rect.height - pad
  tooltip.style.left = `${ Math.max( 4, x ) }px`
  tooltip.style.top = `${ Math.max( 4, y ) }px`
}
function hideTooltip() {
  tooltip.hidden = true
}

// ---- Events ----

deleteSubtreeButton.addEventListener( "click", deleteContextSubtree )

document.addEventListener( "click", ( e ) => {
  if ( ! contextMenu.hidden && ! contextMenu.contains( e.target ) ) hideContextMenu()
} )

document.addEventListener( "contextmenu", ( e ) => {
  if ( contextMenu.contains( e.target ) || e.target.closest( ".node" ) ) return
  hideContextMenu()
  // Right-clicking anywhere else over a rendered tree offers the export items.
  const rendered = treeContainer.querySelector( ".tree-canvas" )
  if ( rendered && treeContainer.contains( e.target ) ) showContextMenu( e, null )
} )

document.addEventListener( "keydown", ( e ) => {
  if ( e.key === "Escape" ) {
    hideContextMenu()
    hideTooltip()
  }
} )

window.addEventListener( "blur", hideContextMenu )
window.addEventListener( "resize", hideContextMenu )
treeContainer.addEventListener( "scroll", hideContextMenu )

chrome.runtime.onMessage.addListener( ( msg ) => {
  if ( msg.type === "treeUpdated" && msg.tabId === activeTabId ) {
    refresh()
  }
} )

chrome.tabs.onActivated.addListener( ( { tabId } ) => {
  activeTabId = tabId
  refresh()
} )

chrome.windows.onFocusChanged.addListener( async ( windowId ) => {
  if ( windowId === chrome.windows.WINDOW_ID_NONE ) return
  const [ tab ] = await chrome.tabs.query( { active: true, windowId } )
  if ( tab ) {
    activeTabId = tab.id
    refresh()
  }
} )

;( async () => {
  const [ tab ] = await chrome.tabs.query( { active: true, currentWindow: true } )
  if ( tab ) {
    activeTabId = tab.id
    refresh()
  }
} )()

// ============================================================
// Image Export
// The live tree is HTML (nodes) layered over an SVG (edges), so it cannot be
// serialized directly. Instead the same layout is re-emitted as a single
// self-contained SVG - favicons inlined as data URIs, CSS variables resolved
// to literal colors - which can then be rasterized on a canvas without
// tainting it. Nothing paints a background, so the PNG keeps its alpha.
// ============================================================

const EXPORT_SCALE = 2 // Raster the PNG at 2x for crisp output.

const copyImageButton = document.getElementById( "copyImageButton" )
const savePngButton = document.getElementById( "savePngButton" )
const saveSvgButton = document.getElementById( "saveSvgButton" )
const copySubtreeImageButton = document.getElementById( "copySubtreeImageButton" )
const toast = document.getElementById( "toast" )

let toastTimer = null
function showToast( message ) {
  toast.textContent = message
  toast.hidden = false
  clearTimeout( toastTimer )
  toastTimer = setTimeout( () => {
    toast.hidden = true
  }, 2000 )
}

function xmlEscape( text ) {
  return String( text )
    .replace( /&/g, "&amp;" )
    .replace( /</g, "&lt;" )
    .replace( />/g, "&gt;" )
    .replace( /"/g, "&quot;" )
}

// ---- Favicon Inlining ----
const iconDataCache = new Map() // page url -> data URI, or null when unavailable

async function faviconDataUrl( pageUrl ) {
  if ( iconDataCache.has( pageUrl ) ) return iconDataCache.get( pageUrl )
  let data = null
  try {
    const res = await fetch( faviconUrl( pageUrl ) )
    if ( res.ok ) {
      const blob = await res.blob()
      data = await new Promise( ( resolve ) => {
        const reader = new FileReader()
        reader.onload = () => resolve( reader.result )
        reader.onerror = () => resolve( null )
        reader.readAsDataURL( blob )
      } )
    }
  } catch {
    data = null
  }
  iconDataCache.set( pageUrl, data )
  return data
}

async function collectIcons( tree ) {
  const icons = new Map()
  await Promise.all(
    Object.values( tree.nodes ).map( async ( n ) => {
      const data = await faviconDataUrl( n.url )
      if ( data ) icons.set( n.url, data )
    } )
  )
  return icons
}

// ---- Standalone SVG ----
function themeColors() {
  const cs = getComputedStyle( document.documentElement )
  const read = ( name, fallback ) => cs.getPropertyValue( name ).trim() || fallback
  return {
    line: read( "--line", "#b8bfc9" ),
    nodeBg: read( "--node-bg", "#ffffff" ),
    nodeBorder: read( "--node-border", "#c9ced6" ),
    current: read( "--current", "#2f81f7" ),
    currentGlow: read( "--current-glow", "rgba(47,129,247,0.25)" ),
    spawn: read( "--spawn", "#a371f7" )
  }
}

function buildTreeSvg( tree, icons ) {
  const c = themeColors()
  const { pos, width, height } = layoutTree( tree )
  const root = tree.nodes[ tree.rootId ]
  const inherited = !! root.inheritedFrom
  const topExtra = inherited ? 34 : 0
  const canvasH = height + topExtra + TAIL_LEN

  const parts = []
  const line = ( x1, y1, x2, y2, stroke, dashed, faded ) =>
    parts.push(
      `<line x1="${ x1 }" y1="${ y1 }" x2="${ x2 }" y2="${ y2 }" stroke="${ stroke }"` +
        ` stroke-width="2" stroke-linecap="round"` +
        ( dashed ? ` stroke-dasharray="4 4"` : "" ) +
        ( faded ? ` opacity="0.55"` : "" ) +
        ` />`
    )

  // ---- Connector Lines ----
  for ( const id in pos ) {
    const n = tree.nodes[ id ]
    const p = pos[ id ]
    const py = p.y + topExtra

    for ( const cid of n.children ) {
      const cp = pos[ cid ]
      const spawn = tree.nodes[ cid ].spawnedTabId != null
      line( p.x, py + NODE_R, cp.x, cp.y + topExtra - NODE_R, spawn ? c.spawn : c.line, spawn, false )
    }

    if ( n.spawnedTabId != null ) {
      line( p.x, py + NODE_R, p.x, py + NODE_R + TAIL_LEN, c.spawn, true, true )
    }
  }

  if ( inherited ) {
    const rp = pos[ tree.rootId ]
    line( rp.x, 6, rp.x, rp.y + topExtra - NODE_R, c.spawn, true, true )
  }

  // ---- Nodes ----
  for ( const id in pos ) {
    const n = tree.nodes[ id ]
    const p = pos[ id ]
    const cy = p.y + topExtra
    const spawned = n.spawnedTabId != null
    const stroke = id === tree.currentNodeId ? c.current : spawned ? c.spawn : c.nodeBorder

    parts.push( `<g><title>${ xmlEscape( n.title || n.url ) }</title>` )
    // Glow ring on the current node, matching the 4px box-shadow spread.
    if ( id === tree.currentNodeId ) {
      parts.push(
        `<circle cx="${ p.x }" cy="${ cy }" r="${ NODE_R + 2 }" fill="none"` +
          ` stroke="${ c.currentGlow }" stroke-width="4" />`
      )
    }
    parts.push(
      `<circle cx="${ p.x }" cy="${ cy }" r="${ NODE_R - 1 }" fill="${ c.nodeBg }"` +
        ` stroke="${ stroke }" stroke-width="2"` +
        ( spawned ? ` stroke-dasharray="4 4"` : "" ) +
        ` />`
    )
    const icon = icons.get( n.url )
    if ( icon ) {
      parts.push( `<image x="${ p.x - 9 }" y="${ cy - 9 }" width="18" height="18" href="${ xmlEscape( icon ) }" />` )
    }
    parts.push( `</g>` )
  }

  // ---- "From parent tab" Label ----
  if ( inherited ) {
    const rp = pos[ tree.rootId ]
    parts.push(
      `<text x="${ rp.x + 12 }" y="14" font-family="system-ui, -apple-system, sans-serif"` +
        ` font-size="10" fill="${ c.spawn }">From parent tab</text>`
    )
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ width }" height="${ canvasH }"` +
    ` viewBox="0 0 ${ width } ${ canvasH }">${ parts.join( "" ) }</svg>`
  return { svg, width, height: canvasH }
}

// ---- Rasterization ----
async function svgToPngBlob( svg, width, height ) {
  const url = URL.createObjectURL( new Blob( [ svg ], { type: "image/svg+xml;charset=utf-8" } ) )
  try {
    const img = await new Promise( ( resolve, reject ) => {
      const i = new Image()
      i.onload = () => resolve( i )
      i.onerror = () => reject( new Error( "Failed to rasterize the tree SVG" ) )
      i.src = url
    } )
    const canvas = document.createElement( "canvas" )
    canvas.width = Math.max( 1, Math.ceil( width * EXPORT_SCALE ) )
    canvas.height = Math.max( 1, Math.ceil( height * EXPORT_SCALE ) )
    // Nothing is filled first, so untouched pixels stay transparent.
    canvas.getContext( "2d" ).drawImage( img, 0, 0, canvas.width, canvas.height )
    return await new Promise( ( resolve ) => canvas.toBlob( resolve, "image/png" ) )
  } finally {
    URL.revokeObjectURL( url )
  }
}

// ---- Export Targets ----
function exportableTree() {
  if ( ! currentTree?.rootId || ! currentTree.nodes[ currentTree.rootId ] ) return null
  return currentTree
}

// Copy of `tree` restricted to `nodeId` and everything below it.
function extractSubtree( tree, nodeId ) {
  const nodes = {}
  const stack = [ nodeId ]
  while ( stack.length ) {
    const id = stack.pop()
    const n = tree.nodes[ id ]
    if ( ! n ) continue
    nodes[ id ] = n
    for ( const cid of n.children ) stack.push( cid )
  }
  if ( ! nodes[ nodeId ] ) return null
  // Detach the new root so it renders without the inherited-parent decoration.
  nodes[ nodeId ] = { ...nodes[ nodeId ], parentId: null, inheritedFrom: undefined }
  return { rootId: nodeId, currentNodeId: tree.currentNodeId, nodes }
}

function exportFileName( extension ) {
  const d = new Date()
  const p = ( v ) => String( v ).padStart( 2, "0" )
  const stamp =
    `${ d.getFullYear() }${ p( d.getMonth() + 1 ) }${ p( d.getDate() ) }` +
    `-${ p( d.getHours() ) }${ p( d.getMinutes() ) }${ p( d.getSeconds() ) }`
  return `histree-${ stamp }.${ extension }`
}

function downloadBlob( blob, fileName ) {
  const url = URL.createObjectURL( blob )
  const a = document.createElement( "a" )
  a.href = url
  a.download = fileName
  a.click()
  setTimeout( () => URL.revokeObjectURL( url ), 10000 )
}

// ---- Menu Actions ----
// Whole tree, or just the subtree under the right-clicked node.
function exportTarget( useSubtree ) {
  const tree = exportableTree()
  if ( ! tree ) return null
  return useSubtree ? extractSubtree( tree, contextNodeId ) : tree
}

async function withExportTree( useSubtree, run ) {
  const target = exportTarget( useSubtree )
  hideContextMenu()
  if ( ! target ) return

  try {
    const icons = await collectIcons( target )
    await run( buildTreeSvg( target, icons ) )
  } catch ( err ) {
    console.error( err )
    showToast( "Export failed" )
  }
}

// The clipboard write is started synchronously so it still runs under the
// menu click's user activation; ClipboardItem accepts the pending PNG.
function copyTreeImage( useSubtree ) {
  const target = exportTarget( useSubtree )
  hideContextMenu()
  if ( ! target ) return

  const png = ( async () => {
    const icons = await collectIcons( target )
    const { svg, width, height } = buildTreeSvg( target, icons )
    const blob = await svgToPngBlob( svg, width, height )
    if ( ! blob ) throw new Error( "Failed to encode the PNG" )
    return blob
  } )()

  navigator.clipboard
    .write( [ new ClipboardItem( { "image/png": png } ) ] )
    .then( () => showToast( "Copied to clipboard" ) )
    .catch( ( err ) => {
      console.error( err )
      showToast( "Copy failed" )
    } )
}

function saveTreePng() {
  return withExportTree( false, async ( { svg, width, height } ) => {
    const blob = await svgToPngBlob( svg, width, height )
    if ( ! blob ) throw new Error( "Failed to encode the PNG" )
    downloadBlob( blob, exportFileName( "png" ) )
    showToast( "Saved as PNG" )
  } )
}

function saveTreeSvg() {
  return withExportTree( false, async ( { svg } ) => {
    downloadBlob( new Blob( [ svg ], { type: "image/svg+xml;charset=utf-8" } ), exportFileName( "svg" ) )
    showToast( "Saved as SVG" )
  } )
}

copyImageButton.addEventListener( "click", () => copyTreeImage( false ) )
copySubtreeImageButton.addEventListener( "click", () => copyTreeImage( true ) )
savePngButton.addEventListener( "click", saveTreePng )
saveSvgButton.addEventListener( "click", saveTreeSvg )
