import test from "node:test";
import assert from "node:assert/strict";
import Tag from "./tag.model.js";
import tagRepository from "./tag.repository.js";

function mockTagQueryChain(resultRows) {
  const captured = { filter: null, skip: null, limit: null };
  const originalFind = Tag.find;
  const originalCount = Tag.countDocuments;

  Tag.find = (filter) => {
    captured.filter = filter;
    return {
      populate() { return this; },
      sort() { return this; },
      skip(n) { captured.skip = n; return this; },
      limit(n) { captured.limit = n; return this; },
      lean: async () => resultRows,
    };
  };
  Tag.countDocuments = async () => resultRows.length;

  return {
    captured,
    restore() {
      Tag.find = originalFind;
      Tag.countDocuments = originalCount;
    },
  };
}

test("getAllTags supports case-insensitive partial substring search with trimmed whitespace", async () => {
  const mock = mockTagQueryChain([{ _id: "id1", tagCode: "INSPIRE-ABCDE-99999" }]);
  try {
    const res = await tagRepository.getAllTags({
      search: "  abcde  ",
      page: 1,
      limit: 20,
    });

    assert.deepEqual(mock.captured.filter.tagCode, { $regex: "abcde", $options: "i" });
    assert.equal(mock.captured.skip, 0);
    assert.equal(mock.captured.limit, 20);
    assert.equal(res.data.length, 1);
    assert.equal(res.meta.total, 1);
    assert.equal(res.meta.page, 1);
    assert.equal(res.meta.limit, 20);
  } finally {
    mock.restore();
  }
});

test("getAllTags supports server-side pagination and clamps page/limit bounds", async () => {
  const mock = mockTagQueryChain([]);
  try {
    const res = await tagRepository.getAllTags({
      page: 3,
      limit: 50,
    });

    assert.equal(mock.captured.skip, 100);
    assert.equal(mock.captured.limit, 50);
    assert.equal(res.meta.page, 3);
    assert.equal(res.meta.limit, 50);
    assert.equal(res.meta.total, 0);
    assert.equal(res.meta.totalPage, 0);
  } finally {
    mock.restore();
  }
});
