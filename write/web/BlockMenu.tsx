import { SideMenuExtension } from "@blocknote/core/extensions";
import { TextSelection } from "prosemirror-state";
import {
  BlockColorsItem,
  DragHandleMenu,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useExtensionState,
  usePortalElement,
} from "@blocknote/react";

/**
 * The menu of the ⠿ handle, like Notion's: duplicate, turn into, move, comment,
 * colours, delete. BlockNote alone only offers "Supprimer" and "Couleurs".
 */

const TURN_INTO: { label: string; type: string; props?: Record<string, unknown> }[] = [
  { label: "Texte", type: "paragraph" },
  { label: "Titre 1", type: "heading", props: { level: 1 } },
  { label: "Titre 2", type: "heading", props: { level: 2 } },
  { label: "Titre 3", type: "heading", props: { level: 3 } },
  { label: "Liste à puces", type: "bulletListItem" },
  { label: "Liste numérotée", type: "numberedListItem" },
  { label: "Cases à cocher", type: "checkListItem" },
  { label: "Citation", type: "quote" },
];

/** Block types whose text can be turned into another kind of text block. */
const TEXT_TYPES = new Set(["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "toggleListItem"]);

function Items() {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext()!;
  const portal = usePortalElement();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  const Item = Components.Generic.Menu.Item;

  const duplicate = () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, ...copy } = block as unknown as { id: string } & Record<string, unknown>;
    const [added] = editor.insertBlocks([copy as never], block, "after");
    if (added) editor.setTextCursorPosition(added, "end");
  };
  const move = (up: boolean) => {
    editor.setTextCursorPosition(block, "end");
    if (up) editor.moveBlocksUp();
    else editor.moveBlocksDown();
  };
  const comment = () => {
    // Select the block's whole text, then open the comment box on it.
    const view = editor.prosemirrorView;
    if (!view) return;
    let range: [number, number] | null = null;
    view.state.doc.descendants((node, pos) => {
      if (range) return false;
      if (node.attrs?.id !== block.id) return true;
      const content = node.firstChild;
      if (content) range = [pos + 2, pos + 1 + content.nodeSize - 1];
      return false;
    });
    if (!range || range[0] >= range[1]) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range[0], range[1])));
    view.focus();
    (editor.getExtension("comments") as { startPendingComment?: () => void } | undefined)?.startPendingComment?.();
  };
  const canTurn = TEXT_TYPES.has(block.type);

  return (
    <>
      <Item className="bn-menu-item" onClick={duplicate}>
        Dupliquer
      </Item>
      {canTurn && (
        <Components.Generic.Menu.Root position="right" sub portalElement={portal}>
          <Components.Generic.Menu.Trigger sub>
            <Item className="bn-menu-item" subTrigger>
              Transformer en
            </Item>
          </Components.Generic.Menu.Trigger>
          <Components.Generic.Menu.Dropdown sub className="bn-menu-dropdown">
            {TURN_INTO.map((t) => {
              const on = t.type === block.type && (t.props?.level ?? null) === ((block.props as { level?: number }).level ?? null);
              return (
                <Item key={t.label} className="bn-menu-item" checked={on} onClick={() => editor.updateBlock(block, { type: t.type, props: t.props ?? {} } as never)}>
                  {t.label}
                </Item>
              );
            })}
          </Components.Generic.Menu.Dropdown>
        </Components.Generic.Menu.Root>
      )}
      <Item className="bn-menu-item" onClick={() => move(true)}>
        Monter
      </Item>
      <Item className="bn-menu-item" onClick={() => move(false)}>
        Descendre
      </Item>
      {canTurn && (
        <Item className="bn-menu-item" onClick={comment}>
          Commenter
        </Item>
      )}
      <BlockColorsItem>Couleurs</BlockColorsItem>
      <TableRowHeaderItem>Ligne d'en-tête</TableRowHeaderItem>
      <TableColumnHeaderItem>Colonne d'en-tête</TableColumnHeaderItem>
      <RemoveBlockItem>Supprimer</RemoveBlockItem>
    </>
  );
}

function Menu() {
  return (
    <DragHandleMenu>
      <Items />
    </DragHandleMenu>
  );
}

// Defined once: a new component on each render would close the menu as soon as it opens.
function HandleMenu() {
  return <SideMenu dragHandleMenu={Menu} />;
}

export function BlockMenu() {
  return <SideMenuController sideMenu={HandleMenu} />;
}
