import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';

// --- TYPE DEFINITIONS ---
interface Transaction {
  date: string
  context: string
  value: number
  id: number
}

interface Match {
  statements: Transaction[]
  ledgers: Transaction[]
  match_type: string
  date_type: string
  value_statements: number
  value_ledgers: number
  count_statements: number
  count_ledgers: number
}

interface Stats {
    processed_statements: number
    processed_ledgers: number
    possible_matches: number
    matches_1_1: number
    matches_1_n: number
    matches_n_1: number
}

interface ApiResponse {
  count_perfect_matches: number
  count_statements: number
  count_ledgers: number
  count_conflicts: number
  count_delta_statements: number
  count_delta_ledgers: number
  stats: Stats
  perfect_matches: Match[]
  conflicts_matches: Match[]
  statements: Transaction[]
  ledgers: Transaction[]
  statements_delta: Transaction[]
  ledgers_delta: Transaction[]
  start_time: string
  end_time: string
  process_duration: number
  owner_id: string
  timeout_occurred: boolean
  elapsed_time: number
}

async function fetchConflicts(ownerId: string): Promise<ApiResponse> {
  const API_URL = 'http://127.0.0.1:8001/api/reconcile';
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      "owner_id": ownerId,
      "days": 3,
    })
  });
  if (!response.ok) {
    throw new Error('Network response was not ok');
  }
  return response.json();
}

// --- GRAPH COMPONENT ---
type NodeType = 'statement' | 'ledger' | 'combination';
interface BaseNode { id: string; type: NodeType; }
interface ItemNode extends BaseNode { type: 'statement' | 'ledger'; data: Transaction; }
interface CombinationNode extends BaseNode {
    type: 'combination';
    data: {
        combinedItems: Transaction[];
        totalValue: number;
        itemType: 'statement' | 'ledger';
    };
}
type GraphNode = ItemNode | CombinationNode;

interface Edge {
    from: string;
    to: string;
    lineStyle: 'solid' | 'dashed';
    markerEnd?: 'arrow';
}
interface GraphData { nodes: GraphNode[]; edges: Edge[]; }
interface Point { x: number; y: number; }
interface NodePosition extends Point { node: GraphNode; cardHeight: number; }

const GraphView = ({ conflicts, highlightId, highlightType }: { conflicts: Match[]; highlightId: string; highlightType: string; }) => {
    const svgRef = useRef<SVGSVGElement>(null);
    const [viewBox, setViewBox] = useState({ x: 0, y: 0, width: 1200, height: 800 });
    const [isPanning, setIsPanning] = useState(false);
    const [startPoint, setStartPoint] = useState<Point>({ x: 0, y: 0 });
    const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);

    const expandedConflictIndices = useMemo(() => {
        if (!expandedNodeId) return new Set<number>();
        const [type, idStr] = expandedNodeId.split('-');
        const id = parseInt(idStr, 10);
        const nodeType = type === 's' ? 'statement' : 'ledger';

        const relatedConflicts = conflicts.filter(c => {
            if (nodeType === 'statement') return c.statements.some(s => s.id === id);
            return c.ledgers.some(l => l.id === id);
        });

        const isExpandable = relatedConflicts.some(c => c.match_type !== '1:1');
        if (!isExpandable) return new Set<number>();
        
        return new Set(relatedConflicts.map(c => conflicts.indexOf(c)));
    }, [conflicts, expandedNodeId]);

    const graphData: GraphData = useMemo(() => {
        const nodes = new Map<string, GraphNode>();
        const edges: Edge[] = [];
        let comboCounter = 0;

        conflicts.forEach((conflict, index) => {
            const isExpanded = expandedConflictIndices.has(index);

            if (isExpanded) {
                 if (conflict.match_type === '1:N') {
                    const s = conflict.statements[0];
                    const sId = `s-${s.id}`;
                    if (!nodes.has(sId)) nodes.set(sId, { id: sId, type: 'statement', data: s });
                    const comboId = `combo-l-${comboCounter++}`;
                    const totalValue = conflict.ledgers.reduce((acc, item) => acc + item.value, 0);
                    nodes.set(comboId, { id: comboId, type: 'combination', data: { combinedItems: conflict.ledgers, totalValue, itemType: 'ledger' }});
                    edges.push({ from: comboId, to: sId, lineStyle: 'dashed', markerEnd: 'arrow' });
                    conflict.ledgers.forEach(l => {
                        const lId = `l-${l.id}`;
                        if (!nodes.has(lId)) nodes.set(lId, { id: lId, type: 'ledger', data: l });
                        edges.push({ from: comboId, to: lId, lineStyle: 'dashed' });
                    });
                } else if (conflict.match_type === 'N:1') {
                    const l = conflict.ledgers[0];
                    const lId = `l-${l.id}`;
                    if (!nodes.has(lId)) nodes.set(lId, { id: lId, type: 'ledger', data: l });
                    const comboId = `combo-s-${comboCounter++}`;
                    const totalValue = conflict.statements.reduce((acc, item) => acc + item.value, 0);
                    nodes.set(comboId, { id: comboId, type: 'combination', data: { combinedItems: conflict.statements, totalValue, itemType: 'statement' }});
                    edges.push({ from: comboId, to: lId, lineStyle: 'dashed', markerEnd: 'arrow' });
                    conflict.statements.forEach(s => {
                        const sId = `s-${s.id}`;
                        if (!nodes.has(sId)) nodes.set(sId, { id: sId, type: 'statement', data: s });
                        edges.push({ from: comboId, to: sId, lineStyle: 'dashed' });
                    });
                } else if (conflict.match_type === 'N:M') {
                    const comboSId = `combo-s-${comboCounter++}`;
                    const totalStatementsValue = conflict.statements.reduce((acc, item) => acc + item.value, 0);
                    nodes.set(comboSId, { id: comboSId, type: 'combination', data: { combinedItems: conflict.statements, totalValue: totalStatementsValue, itemType: 'statement' }});
                    const comboLId = `combo-l-${comboCounter++}`;
                    const totalLedgersValue = conflict.ledgers.reduce((acc, item) => acc + item.value, 0);
                    nodes.set(comboLId, { id: comboLId, type: 'combination', data: { combinedItems: conflict.ledgers, totalValue: totalLedgersValue, itemType: 'ledger' }});
                    edges.push({ from: comboSId, to: comboLId, lineStyle: 'dashed' });
                    conflict.statements.forEach(s => {
                        const sId = `s-${s.id}`;
                        if (!nodes.has(sId)) nodes.set(sId, { id: sId, type: 'statement', data: s });
                        edges.push({ from: comboSId, to: sId, lineStyle: 'dashed' });
                    });
                    conflict.ledgers.forEach(l => {
                        const lId = `l-${l.id}`;
                        if (!nodes.has(lId)) nodes.set(lId, { id: lId, type: 'ledger', data: l });
                        edges.push({ from: comboLId, to: lId, lineStyle: 'dashed' });
                    });
                } else { 
                    const s = conflict.statements[0];
                    const l = conflict.ledgers[0];
                    const sId = `s-${s.id}`;
                    const lId = `l-${l.id}`;
                    if (!nodes.has(sId)) nodes.set(sId, { id: sId, type: 'statement', data: s });
                    if (!nodes.has(lId)) nodes.set(lId, { id: lId, type: 'ledger', data: l });
                    edges.push({ from: sId, to: lId, lineStyle: 'solid' });
                }
            } else {
                const statementIds = conflict.statements.map(s => {
                    const sId = `s-${s.id}`;
                    if (!nodes.has(sId)) nodes.set(sId, { id: sId, type: 'statement', data: s });
                    return sId;
                });
                const ledgerIds = conflict.ledgers.map(l => {
                    const lId = `l-${l.id}`;
                    if (!nodes.has(lId)) nodes.set(lId, { id: lId, type: 'ledger', data: l });
                    return lId;
                });
                
                switch (conflict.match_type) {
                    case '1:1':
                        edges.push({ from: statementIds[0], to: ledgerIds[0], lineStyle: 'solid' });
                        break;
                    case '1:N':
                        ledgerIds.forEach(lId => {
                            edges.push({ from: lId, to: statementIds[0], lineStyle: 'dashed', markerEnd: 'arrow' });
                        });
                        break;
                    case 'N:1':
                        statementIds.forEach(sId => {
                            edges.push({ from: sId, to: ledgerIds[0], lineStyle: 'dashed', markerEnd: 'arrow' });
                        });
                        break;
                    case 'N:M':
                        statementIds.forEach(sId => {
                            ledgerIds.forEach(lId => {
                                edges.push({ from: sId, to: lId, lineStyle: 'dashed' });
                            });
                        });
                        break;
                }
            }
        });
        return { nodes: Array.from(nodes.values()), edges };
    }, [conflicts, expandedConflictIndices]);

    const { nodePositions, graphHeight, graphWidth } = useMemo(() => {
        if (graphData.nodes.length === 0) return { nodePositions: [], graphHeight: 800, graphWidth: 1200 };

        const positions = new Map<string, NodePosition>();
        const columns: GraphNode[][] = [];
        const columnX: number[] = [];
        
        let statements = graphData.nodes.filter(n => n.type === 'statement');
        let ledgers = graphData.nodes.filter(n => n.type === 'ledger');
        let comboS = graphData.nodes.filter(n => n.type === 'combination' && n.data.itemType === 'statement');
        let comboL = graphData.nodes.filter(n => n.type === 'combination' && n.data.itemType === 'ledger');
        
        if (statements.length > 0) columns.push(statements);
        if (comboS.length > 0) columns.push(comboS);
        if (comboL.length > 0) columns.push(comboL);
        if (ledgers.length > 0) columns.push(ledgers);
        
        const totalWidth = 350 * Math.max(1, columns.length -1) + 600;
        let currentX = 300;
        columns.forEach(() => {
            columnX.push(currentX);
            currentX += 350;
        });

        const ITEM_CARD_HEIGHT = 110;
        const COMBO_CARD_BASE_HEIGHT = 80;
        const COMBO_CARD_ITEM_HEIGHT = 22;
        const NODE_MARGIN_Y = 40;
        const getNodeCardHeight = (node: GraphNode): number => {
            if (node.type === 'combination') {
                return COMBO_CARD_BASE_HEIGHT + node.data.combinedItems.length * COMBO_CARD_ITEM_HEIGHT;
            }
            return ITEM_CARD_HEIGHT;
        };

        let totalHeight = 0;
        columns.forEach((col, colIndex) => {
            let yCursor = 60;
            col.forEach(node => {
                const cardHeight = getNodeCardHeight(node);
                positions.set(node.id, { node, x: columnX[colIndex], y: yCursor + cardHeight / 2, cardHeight });
                yCursor += cardHeight + NODE_MARGIN_Y;
            });
            if (yCursor > totalHeight) totalHeight = yCursor;
        });

        const effectiveGraphHeight = Math.max(800, totalHeight);
        return { nodePositions: Array.from(positions.values()), graphHeight: effectiveGraphHeight, graphWidth: totalWidth };
    }, [graphData]);

    useEffect(() => {
        const initialVB = { x: 0, y: 0, width: graphWidth, height: graphHeight };
        setViewBox(initialVB);
    }, [graphHeight, graphWidth]);

    const nodeMap = useMemo(() => new Map(nodePositions.map(p => [p.node.id, p])), [nodePositions]);

    const handleNodeClick = (e: React.MouseEvent, node: GraphNode) => {
        e.stopPropagation();
        if (expandedNodeId === node.id) {
            setExpandedNodeId(null);
        } else {
            setExpandedNodeId(node.id);
        }
    };
    
    const handleWheel = (e: React.WheelEvent) => { e.preventDefault(); const { deltaY } = e; const scaleFactor = 1.1; const newWidth = deltaY > 0 ? viewBox.width * scaleFactor : viewBox.width / scaleFactor; const newHeight = deltaY > 0 ? viewBox.height * scaleFactor : viewBox.height / scaleFactor; const svg = svgRef.current; if (!svg) return; const rect = svg.getBoundingClientRect(); const mouseX = e.clientX - rect.left; const mouseY = e.clientY - rect.top; const newX = viewBox.x + (mouseX / rect.width) * (viewBox.width - newWidth); const newY = viewBox.y + (mouseY / rect.height) * (viewBox.height - newHeight); setViewBox({ x: newX, y: newY, width: newWidth, height: newHeight }); };
    const handleMouseDown = (e: React.MouseEvent) => { if ((e.target as HTMLElement).closest('.node-card-container')) return; setIsPanning(true); setStartPoint({ x: e.clientX, y: e.clientY }); };
    const handleMouseMove = (e: React.MouseEvent) => { if (!isPanning || !svgRef.current) return; const scaleX = viewBox.width / svgRef.current.clientWidth; const scaleY = viewBox.height / svgRef.current.clientHeight; const dx = (e.clientX - startPoint.x) * scaleX; const dy = (e.clientY - startPoint.y) * scaleY; setViewBox(v => ({ ...v, x: v.x - dx, y: v.y - dy })); setStartPoint({ x: e.clientX, y: e.clientY }); };
    const handleMouseUp = () => setIsPanning(false);

    if (conflicts.length === 0) return <div className="no-conflicts-message"><p>Nenhum conflito encontrado para o filtro aplicado.</p></div>;
    
    const highlightedNodeId = highlightId ? `${highlightType === 'statement' ? 's' : 'l'}-${highlightId}` : null;
    const scale = graphWidth / viewBox.width;
    const showDetails = scale > 0.5;

    return (
        <svg ref={svgRef} className="graph-svg" viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`} onWheel={handleWheel} onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp} onClick={() => setExpandedNodeId(null)}>
            <defs>
                <marker id="arrowhead-end" viewBox="0 -5 10 10" refX="10" refY="0" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,-5L10,0L0,5" fill="#888"></path>
                </marker>
            </defs>
            <g>
                {graphData.edges.map((edge, i) => {
                    const fromPos = nodeMap.get(edge.from);
                    const toPos = nodeMap.get(edge.to);
                    if (!fromPos || !toPos) return null;
                    
                    const dx = toPos.x - fromPos.x;
                    const dy = toPos.y - fromPos.y;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist === 0) return null;

                    const NODE_RADIUS = 18;

                    let x1 = fromPos.x + (dx / dist) * NODE_RADIUS;
                    let y1 = fromPos.y + (dy / dist) * NODE_RADIUS;
                    let x2 = toPos.x - (dx / dist) * NODE_RADIUS;
                    let y2 = toPos.y - (dy / dist) * NODE_RADIUS;

                    const markerEndUrl = edge.markerEnd ? `url(#arrowhead-end)` : undefined;
                    
                    return (
                        <line
                            key={i}
                            x1={x1} y1={y1}
                            x2={x2} y2={y2}
                            className={`graph-edge ${edge.lineStyle === 'dashed' ? 'dashed' : ''}`}
                            markerEnd={markerEndUrl}
                        />
                    );
                })}
                {nodePositions.map(({ node, x, y, cardHeight }) => {
                    const isCombination = node.type === 'combination'; const cardWidth = 220;
                    const isCardLeft = (node.type === 'statement') || (isCombination && (node as CombinationNode).data.itemType === 'ledger');
                    const cardX = isCardLeft ? -cardWidth - 35 : 35;
                        return (
                        <g key={node.id} transform={`translate(${x}, ${y})`} className={`graph-node ${node.type} ${node.id === highlightedNodeId ? 'highlighted' : ''}`} onClick={(e) => handleNodeClick(e, node)}>
                            {isCombination ? <rect width="20" height="20" x="-10" y="-10" /> : <circle r={10} />}
                            {node.type !== 'combination' && <text y={-20} x={0}>{node.type === 'statement' ? 'Extrato' : 'Razão'}: {(node as ItemNode).data.id}</text>}
                            {showDetails && (
                                <foreignObject x={cardX} y={-cardHeight / 2} width={cardWidth} height={cardHeight} className="node-card-container" onWheel={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
                                    {node.type === 'combination' ? (
                                        <div className="node-card combination-card" {...{ xmlns: "http://www.w3.org/1999/xhtml" }}>
                                            <strong>Combinação ({ (node.data as any).itemType === 'statement' ? 'Extratos' : 'Razões' })</strong>
                                            <p>Itens: {node.data.combinedItems.length}</p>
                                            <p>Valor Total: {(node.data as any).totalValue.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
                                            <div className="combination-details">
                                                {(node.data.combinedItems as (Transaction)[]).map(item => (<div key={item.id} className="combination-item"><span>ID: {item.id}</span><span>{item.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</span></div>))}
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="node-card" {...{ xmlns: "http://www.w3.org/1999/xhtml" }}>
                                            <p><strong>ID: {(node.data as any).id} ({node.type})</strong></p><p>Valor: {(node.data as any).value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p><p>Data: {(node.data as any).date}</p><p>Contexto: {(node.data as any).context}</p>
                                        </div>
                                    )}
                                </foreignObject>
                            )}
                        </g>
                    );
                })}
            </g>
        </svg>
    );
};

// --- DATA VIEW COMPONENTS ---
const DataTableView = ({ items, type }: { items: (Transaction)[]; type: 'statement' | 'ledger' }) => {
    if (!items || items.length === 0) {
        return <p className="no-conflicts-message">Nenhum dado de '{type}' para exibir.</p>;
    }
    const headers = ['ID', 'Data', 'Valor', 'Contexto'];
    return (
        <div className="data-table-container">
            <table className="data-table">
                <thead>
                    <tr>{headers.map(h => <th key={h}>{h}</th>)}</tr>
                </thead>
                <tbody>
                    {items.map((item) => (
                        <tr key={item.id}>
                            <td>{item.id}</td>
                            <td>{item.date}</td>
                            <td>{item.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</td>
                            <td>{item.context}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const MatchesView = ({ matches }: { matches: Match[] }) => {
    const [openAccordion, setOpenAccordion] = useState<string | null>(null);

    const groupedMatches = useMemo(() => {
        const groups: Record<string, Match[]> = { '1:1': [], '1:N': [], 'N:1': [], 'Outros': [] };
        matches.forEach(match => {
            if (groups[match.match_type]) {
                groups[match.match_type].push(match);
            } else {
                groups['Outros'].push(match);
            }
        });
        return groups;
    }, [matches]);

    const order = ['1:1', '1:N', 'N:1', 'Outros'];

    if (!matches || matches.length === 0) {
        return <p className="no-conflicts-message">Nenhum match para exibir.</p>;
    }

    return (
        <div className="data-table-container">
            <div className="accordion-container">
                {order.map(type => {
                    const group = groupedMatches[type];
                    if (!group || group.length === 0) return null;
                    return (
                         <div key={type} className="accordion-item">
                            <button
                                className="accordion-header"
                                onClick={() => setOpenAccordion(openAccordion === type ? null : type)}
                                aria-expanded={openAccordion === type}
                            >
                                <span>{type} Matches ({group.length})</span>
                                <span className={`accordion-icon ${openAccordion === type ? 'open' : ''}`}>&#9660;</span>
                            </button>
                            {openAccordion === type && (
                                <div className="accordion-content">
                                     {group.map((match, index) => (
                                        <div key={index} className="match-item">
                                            <div className="match-header">
                                                <strong>Match #{index + 1}</strong>
                                                <span>Data: {match.date_type}</span>
                                            </div>
                                            <div className="match-body">
                                                <div className="match-column">
                                                    <h4>Extratos ({match.statements.length})</h4>
                                                    {match.statements.map(s => (
                                                        <div key={`s-${s.id}`} className="match-card">
                                                            <p><strong>ID: {s.id}</strong></p>
                                                            <p>{s.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
                                                            <p>{s.date}</p>
                                                            <p>{s.context}</p>
                                                        </div>
                                                    ))}
                                                </div>
                                                <div className="match-column">
                                                    <h4>Razões ({match.ledgers.length})</h4>
                                                    {match.ledgers.map(l => (
                                                        <div key={`l-${l.id}`} className="match-card">
                                                            <p><strong>ID: {l.id}</strong></p>
                                                            <p>{l.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
                                                            <p>{l.date}</p>
                                                            <p>{l.context}</p>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )
                })}
            </div>
        </div>
    );
};


// --- UI COMPONENTS ---
const OwnerIdForm = ({ onSubmit, isLoading }: { onSubmit: (ownerId: string) => void; isLoading: boolean; }) => {
  const [ownerId, setOwnerId] = useState('');
  const handleSubmit = (e: React.FormEvent) => { e.preventDefault(); if (ownerId.trim()) { onSubmit(ownerId.trim()); } };
  return ( <div className="app-container"><form onSubmit={handleSubmit} className="form-container"><h1>Visualizador de Conflitos</h1><div className="input-group"><label htmlFor="ownerId">ID do Proprietário</label><input type="text" id="ownerId" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} placeholder="Ex: Medium" required aria-label="ID do Proprietário"/></div><button type="submit" disabled={isLoading || !ownerId.trim()}>{isLoading ? 'Buscando...' : 'Buscar Conflitos'}</button></form></div> );
};

const Summary = ({ data }: { data: ApiResponse }) => ( <div className="summary-container"><div className="summary-card"><h3>Conflitos</h3><p>{data.count_conflicts}</p></div><div className="summary-card"><h3>Matches</h3><p>{data.count_perfect_matches}</p></div><div className="summary-card"><h3>Extratos</h3><p>{data.count_statements}</p></div><div className="summary-card"><h3>Razões</h3><p>{data.count_ledgers}</p></div><div className="summary-card"><h3>Delta Extratos</h3><p>{data.count_delta_statements}</p></div><div className="summary-card"><h3>Delta Razões</h3><p>{data.count_delta_ledgers}</p></div></div> );

const Search = ({ allIds, searchId, setSearchId, searchType, setSearchType }: { allIds: number[]; searchId: string; setSearchId: (id: string) => void; searchType: 'statement' | 'ledger'; setSearchType: (type: 'statement' | 'ledger') => void; }) => {
    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (allIds.length === 0 || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const currentId = parseInt(searchId, 10);
        const currentIndex = allIds.indexOf(currentId);
        let nextIndex;
        if (e.key === 'ArrowUp') {
            nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % allIds.length;
        } else { // ArrowDown
            nextIndex = currentIndex <= 0 ? allIds.length - 1 : currentIndex - 1;
        }
        setSearchId(allIds[nextIndex].toString());
    };
    return (
        <div className="search-container">
            <h2>Filtrar Conflitos</h2>
            <div className="input-group">
                <label htmlFor="search-type">Tipo de ID</label>
                <select id="search-type" value={searchType} onChange={e => { setSearchType(e.target.value as 'statement' | 'ledger'); setSearchId(''); }}>
                    <option value="statement">Extrato</option>
                    <option value="ledger">Razão</option>
                </select>
            </div>
            <div className="input-group">
                <label htmlFor="search-id">ID para Pesquisar</label>
                <input type="number" id="search-id" value={searchId} onChange={e => setSearchId(e.target.value)} onKeyDown={handleKeyDown} placeholder="Use as setas para navegar..." />
            </div>
        </div>
    );
};

// --- MAIN APP COMPONENT ---
type TabType = 'conflicts' | 'matches' | 'statements' | 'ledgers' | 'statements_delta' | 'ledgers_delta';

const App = () => {
  const [apiResponse, setApiResponse] = useState<ApiResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchId, setSearchId] = useState('');
  const [searchType, setSearchType] = useState<'statement' | 'ledger'>('statement');
  const [activeTab, setActiveTab] = useState<TabType>('conflicts');

  const handleFetch = async (ownerId: string) => { setIsLoading(true); setError(null); try { const data = await fetchConflicts(ownerId); setApiResponse(data); } catch (e) { setError('Falha ao buscar os dados.'); console.error(e); } finally { setIsLoading(false); } };
  
  const filteredConflicts = useMemo(() => {
    if (!apiResponse) return []; if (!searchId) return apiResponse.conflicts_matches;
    const numericId = parseInt(searchId, 10); if (isNaN(numericId)) return apiResponse.conflicts_matches;
    const initialConflicts = apiResponse.conflicts_matches.filter(conflict => (searchType === 'statement' ? conflict.statements.some(s => s.id === numericId) : conflict.ledgers.some(l => l.id === numericId)));
    if (initialConflicts.length === 0) return [];
    const relatedIds = new Set<number>();
    if (searchType === 'statement') { initialConflicts.forEach(c => c.ledgers.forEach(l => relatedIds.add(l.id))); } else { initialConflicts.forEach(c => c.statements.forEach(s => relatedIds.add(s.id))); }
    const finalConflicts = new Set<Match>(initialConflicts);
    apiResponse.conflicts_matches.forEach(conflict => {
        let match = false;
        if (searchType === 'statement') { if (conflict.ledgers.some(l => relatedIds.has(l.id))) match = true; } 
        else { if (conflict.statements.some(s => relatedIds.has(s.id))) match = true; }
        if (match) finalConflicts.add(conflict);
    });
    return Array.from(finalConflicts);
  }, [apiResponse, searchId, searchType]);

  const allConflictIds = useMemo(() => {
    if (!apiResponse) return [];
    const ids = new Set<number>();
    apiResponse.conflicts_matches.forEach(c => {
        (searchType === 'statement' ? c.statements : c.ledgers).forEach(item => ids.add(item.id));
    });
    return Array.from(ids).sort((a, b) => a - b);
  }, [apiResponse, searchType]);

  const renderContent = () => {
    switch (activeTab) {
      case 'conflicts':
        return <GraphView conflicts={filteredConflicts} highlightId={searchId} highlightType={searchType} />;
      case 'matches':
        return <MatchesView matches={apiResponse.perfect_matches} />;
      case 'statements':
        return <DataTableView items={apiResponse.statements} type="statement" />;
      case 'ledgers':
        return <DataTableView items={apiResponse.ledgers} type="ledger" />;
      case 'statements_delta':
        return <DataTableView items={apiResponse.delta_statements} type="statement" />;
      case 'ledgers_delta':
        return <DataTableView items={apiResponse.delta_ledgers} type="ledger" />;
      default:
        return null;
    }
  };

  if (!apiResponse) { return ( <div className="app-container">{error ? <p className="error">{error}</p> : null}<OwnerIdForm onSubmit={handleFetch} isLoading={isLoading} /></div> ); }
  
  return (
    <div className="main-view">
      <aside className="sidebar">
        <h2>Painel de Controle</h2>
        <Summary data={apiResponse} />
        {activeTab === 'conflicts' && (
          <Search allIds={allConflictIds} searchId={searchId} setSearchId={setSearchId} searchType={searchType} setSearchType={setSearchType} />
        )}
      </aside>
      <main className="content-area">
        <div className="tabs-container">
            <button className={`tab-button ${activeTab === 'conflicts' ? 'active' : ''}`} onClick={() => setActiveTab('conflicts')}>Conflitos</button>
            <button className={`tab-button ${activeTab === 'matches' ? 'active' : ''}`} onClick={() => setActiveTab('matches')}>Matches</button>
            <button className={`tab-button ${activeTab === 'statements' ? 'active' : ''}`} onClick={() => setActiveTab('statements')}>Extratos</button>
            <button className={`tab-button ${activeTab === 'ledgers' ? 'active' : ''}`} onClick={() => setActiveTab('ledgers')}>Razões</button>
            <button className={`tab-button ${activeTab === 'statements_delta' ? 'active' : ''}`} onClick={() => setActiveTab('statements_delta')}>Delta Extratos</button>
            <button className={`tab-button ${activeTab === 'ledgers_delta' ? 'active' : ''}`} onClick={() => setActiveTab('ledgers_delta')}>Delta Razões</button>
        </div>
        <div className="tab-content">
          {renderContent()}
        </div>
      </main>
    </div>
  );
};

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<App />);
}
