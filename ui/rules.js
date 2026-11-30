// The one place the screens call the rules from.
//
// The rules themselves are in core/, each ported from the iPhone's own code with its tests.
// This file only gives them the names the screens use, so a screen never needs to know which
// file a rule lives in.

import * as actions from '../core/actions.js';
import * as placesCore from '../core/places.js';
import * as labelsCore from '../core/labels.js';
import * as searchCore from '../core/search.js';
import * as lookupCore from '../core/lookup.js';
import * as looking from '../core/looking.js';
import * as aiCore from '../core/ai.js';

/** The screens name a choice of labels as { kind, id }; the label rules take the iPhone's own shapes. */
function printChoice(choice) {
  if (choice.kind === 'area') return { area: choice.id };
  if (choice.kind === 'shelf') return { shelf: choice.id };
  if (choice.kind === 'location') return { location: choice.id };
  return choice.kind;
}

// ---- asking the product list a browser page is allowed to read ----

async function lookUp(code) {
  const answer = await lookupCore.productForBarcode(code, { lists: ['foodFacts'] });
  return answer.kind === 'found' ? { status: 'found', found: answer.product } : { status: answer.kind };
}

export const rules = {
  // ---- items and stock ----
  move: actions.move,
  moveAll: actions.moveAll,
  setExpiry: actions.redate,
  discardExpiring: actions.throwOutBatch,
  clearExpired: actions.clearExpired,
  editItem: actions.editItem,
  deleteItem: actions.deleteItem,
  /** Gives an item a picture, or takes it away (null). Nothing else about it changes. */
  setPhoto: (house, { item, photo, now }) => actions.editItem(house, { item, photo, now }),
  /** A brand-new item, as the iPhone's form makes one: never quietly merged into one of the same name (the form asks first). */
  addNewItem: (house, input) => actions.addNew(house, { ...input, keepSeparate: true }),
  removeWholeBin: actions.removeWholeBin,
  recordWholeBin: (house, { location, draft, replacing, device, now }) => actions.recordWholeBin(house, {
    name: draft.name, category: draft.category, details: draft.details, photo: draft.photo ?? null, replacing, location, device, now,
  }),
  applyShelf: actions.applyShelf,

  // ---- looking things up in the house ----
  search: searchCore.search,
  searchItems: (house, typed) => searchCore.search(house, typed).items.map((hit) => hit.item),
  itemsLike: looking.itemsLike,
  itemSeen: looking.itemSeen,
  itemsSeen: looking.itemsSeen,
  knownItems: looking.knownItems,
  takeCandidates: looking.takeCandidates,
  shelfKnown: looking.shelfKnown,
  shelfLines: looking.shelfLines,
  wholeBinsToAskAbout: (house, { before, location }) => looking.wholeBinsToAskAbout(house, { name: before, location }),
  othersLike: (house, item) => looking.others(house, { item }),
  historyFor: (house, item) => looking.history(house, { item }),
  lastAddress: (house, item) => looking.lastAddress(house, { item }),
  addedAt: looking.added,

  // ---- barcodes ----
  askable: lookupCore.askable,
  lookUp,

  // ---- places ----
  setPurpose: placesCore.setPurpose,
  park: placesCore.park,
  unpark: placesCore.unpark,
  places: {
    defaultLocationCount: placesCore.DEFAULT_LOCATION_COUNT,
    maxLocationsPerCall: placesCore.MAX_LOCATIONS_PER_CALL,
    looseLetters: placesCore.LOOSE_LETTERS,
    isLooseArea: placesCore.isLooseArea,
    nextShelfLetter: (house, { area }) => placesCore.nextShelfLetter(house.shelves.filter((shelf) => shelf.areaId === area).map((shelf) => shelf.letter)),
    addArea: placesCore.addArea,
    addShelf: (house, { area, locationCount, letter, now }) => placesCore.addShelf(house, { area, count: locationCount, letter, now }),
    addLocations: placesCore.addLocations,
    addLooseBins: placesCore.addLooseBins,
    looseBinsPlan: placesCore.looseBinsPlan,
    makeAll: placesCore.makeAll,
    planShelf: placesCore.planShelf,
    describeLabelPlan: placesCore.describeLabelPlan,
    renameArea: placesCore.renameArea,
    setShelfNickname: placesCore.setShelfNickname,
    moveShelf: placesCore.moveShelf,
    renumber: placesCore.renumber,
    deleteLocation: placesCore.removeLocation,
    deleteShelf: placesCore.removeShelf,
    deleteArea: placesCore.removeArea,
  },
  labels: {
    toPrint: (house, choice) => labelsCore.toPrint(house, printChoice(choice)),
    markPrinted: labelsCore.markPrinted,
    summary: labelsCore.printSummary,
    staleNotice: labelsCore.staleNotice,
  },

  // ---- the AI scans, with the person's own key ----
  ai: {
    defaultModel: aiCore.DEFAULT_MODEL,
    models: aiCore.MODEL_CHOICES,
    scanItem: ({ key, model, photo, known, kind }) => aiCore.scanItem({ key, model, jpeg: photo, known, kind }),
    scanShelf: ({ key, model, photo, here, elsewhere }) => aiCore.scanShelf({ key, model, jpeg: photo, here, elsewhere }),
    testKey: ({ key, model }) => aiCore.testKey({ key, model }),
    addUsage: (tally, usage, date) => aiCore.addUsage(tally ?? aiCore.newTally(), usage, date),
    usageLine: (tally, date) => aiCore.usageLine(tally ?? aiCore.newTally(), date),
    cropRect: aiCore.cropRect,
    barcodeKinds: aiCore.BARCODE_KINDS,
    productBarcode: aiCore.productBarcode,
  },
};
