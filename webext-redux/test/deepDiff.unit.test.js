import deepDiff from "../src/strategies/deepDiff/diff"
import patchDeepDiff from "../src/strategies/deepDiff/patch"
import makeDiff from "../src/strategies/deepDiff/makeDiff"
import {
  DIFF_STATUS_ARRAY_UPDATED,
  DIFF_STATUS_KEYS_UPDATED,
  DIFF_STATUS_REMOVED,
  DIFF_STATUS_UPDATED,
} from "../src/strategies/constants"
import sinon from "sinon"

describe("deepDiff strategy", () => {
  describe("#diff()", () => {
    it("should return an object containing updated fields", () => {
      const old = { a: 1 }
      const latest = { a: 2, b: 3 }
      const diff = deepDiff(old, latest)

      expect(diff.length).toStrictEqual(2)
      expect(diff).toStrictEqual([
        {
          key: "a",
          value: 2,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "b",
          value: 3,
          change: DIFF_STATUS_UPDATED,
        },
      ])
    })

    it("should return an object containing removed fields", () => {
      const old = { b: 1 }
      const latest = {}
      const diff = deepDiff(old, latest)

      expect(diff.length).toStrictEqual(1)
      expect(diff).toStrictEqual([
        {
          key: "b",
          change: DIFF_STATUS_REMOVED,
        },
      ])
    })

    it("should not mark falsy values as removed", () => {
      const old = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 }
      const latest = {
        a: 0,
        b: null,
        c: undefined,
        d: false,
        e: NaN,
        f: "",
        g: "",
      }
      const diff = deepDiff(old, latest)

      expect(diff.length).toStrictEqual(7)
      expect(diff).toStrictEqual([
        {
          key: "a",
          value: 0,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "b",
          value: null,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "c",
          value: undefined,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "d",
          value: false,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "e",
          value: NaN,
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "f",
          value: "",
          change: DIFF_STATUS_UPDATED,
        },
        {
          key: "g",
          value: "",
          change: DIFF_STATUS_UPDATED,
        },
      ])
    })

    describe("when references to keys are equal", () => {
      let old, latest

      beforeEach(() => {
        old = { a: { b: 1 } }
        latest = { ...old }
      })

      it("should not generate a diff", () => {
        const diff = deepDiff(old, latest)

        expect(diff.length).toStrictEqual(0)
      })

      it("should not compare nested values", () => {
        let accessed = false

        sinon.stub(old.a, "b").get(() => {
          accessed = true
          return 1
        })
        deepDiff(old, latest)
        expect(accessed).toStrictEqual(false)
        latest.a.b
        expect(accessed).toStrictEqual(true)
      })
    })

    describe("when references to keys are different", () => {
      let old, latest

      beforeEach(() => {
        old = { a: { b: 1 } }
        latest = { a: { b: 1 } }
      })

      it("should generate a diff", () => {
        const diff = deepDiff(old, latest)

        expect(diff).toStrictEqual([
          {
            key: "a",
            change: DIFF_STATUS_KEYS_UPDATED,
            value: [],
          },
        ])
      })

      it("should compare nested values", () => {
        let accessed = false

        sinon.stub(old.a, "b").get(() => {
          accessed = true
          return 1
        })
        deepDiff(old, latest)
        expect(accessed).toStrictEqual(true)
      })
    })

    describe("when values are different", () => {
      let old, latest

      beforeEach(() => {
        old = { a: { b: 1, c: 2 } }
        latest = { a: { ...old.a, b: 3, d: 4 } }
      })

      it("should generate a diff", () => {
        const diff = deepDiff(old, latest)

        expect(diff).toStrictEqual([
          {
            key: "a",
            change: DIFF_STATUS_KEYS_UPDATED,
            value: [
              {
                key: "b",
                change: DIFF_STATUS_UPDATED,
                value: 3,
              },
              {
                key: "d",
                change: DIFF_STATUS_UPDATED,
                value: 4,
              },
            ],
          },
        ])
      })
    })

    describe("when a null value is being replaced with an object", () => {
      it("should generate a diff", () => {
        const old = { a: null }
        const latest = { a: { b: 1 } }

        const diff = deepDiff(old, latest)

        expect(diff.length).toStrictEqual(1)
        expect(diff).toStrictEqual([
          {
            key: "a",
            value: { b: 1 },
            change: DIFF_STATUS_UPDATED,
          },
        ])
      })
    })

    describe("shouldContinue param", () => {
      let old, latest, shouldContinue, diff

      beforeEach(() => {
        old = {
          a: { b: 1, c: 2, i: { j: 6 } },
          e: { f: 5, g: { h: { k: 2 } } },
        }
        latest = { ...old, e: { ...old.e, g: { h: { k: 3 } } } }
        shouldContinue = sinon.spy(() => true)
        diff = deepDiff(old, latest, shouldContinue)
      })

      it("should be called on each object-like value that's different", () => {
        // Expect calls for e, e.g, and e.g.h, but *not* a or a.i
        expect(shouldContinue.callCount).toStrictEqual(3)
      })

      it("should be called with the right context", () => {
        expect(shouldContinue.calledWith(old.e, latest.e, ["e"])).toStrictEqual(
          true,
        )
        expect(shouldContinue.calledWith(old.e.g, latest.e.g, ["e", "g"])).toBe(
          true,
        )
        expect(
          shouldContinue.calledWith(old.e.g.h, latest.e.g.h, ["e", "g", "h"]),
        ).toBe(true)
      })

      describe("with default logic", () => {
        it("should not affect the diff", () => {
          expect(diff).toStrictEqual([
            {
              key: "e",
              change: "updated_keys",
              value: [
                {
                  key: "g",
                  change: "updated_keys",
                  value: [
                    {
                      key: "h",
                      change: "updated_keys",
                      value: [
                        {
                          key: "k",
                          change: "updated",
                          value: 3,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ])
        })
      })

      describe("with custom logic", () => {
        it("should honor the custom logic", () => {
          // Stop at the second level
          shouldContinue = sinon.spy(
            (oldObj, newObj, context) => context.length <= 1,
          )
          diff = deepDiff(old, latest, shouldContinue)
          expect(shouldContinue.callCount).toStrictEqual(2)
          expect(
            shouldContinue.calledWith(old.e, latest.e, ["e"]),
          ).toStrictEqual(true)
          expect(
            shouldContinue.calledWith(old.e.g, latest.e.g, ["e", "g"]),
          ).toBe(true)
          expect(
            shouldContinue.calledWith(old.e.g.h, latest.e.g.h, ["e", "g", "h"]),
          ).toStrictEqual(false)
          expect(diff).toStrictEqual([
            {
              key: "e",
              change: "updated_keys",
              value: [
                {
                  key: "g",
                  change: "updated",
                  // Diff stopped here
                  value: { h: { k: 3 } },
                },
              ],
            },
          ])
        })
      })
    })

    describe("handles array values", () => {
      it("should generate an array patch for an appended item", () => {
        const old = {
          a: [1],
        }
        const latest = {
          a: [1, 2],
        }

        const diff = deepDiff(old, latest)

        // console.log('***** arrays', diff);
        expect(diff.length).toStrictEqual(1)
        expect(diff).toStrictEqual([
          {
            key: "a",
            change: DIFF_STATUS_ARRAY_UPDATED,
            value: [
              {
                type: "add",
                oldPos: 1,
                newPos: 1,
                items: [2],
              },
            ],
          },
        ])
      })

      it("should generate an array patch for an inserted item", () => {
        const old = {
          a: [1, 3],
        }
        const latest = {
          a: [1, 2, 3],
        }

        const diff = deepDiff(old, latest)

        // console.log('***** arrays', diff);
        expect(diff.length).toStrictEqual(1)
        expect(diff).toStrictEqual([
          {
            key: "a",
            change: DIFF_STATUS_ARRAY_UPDATED,
            value: [
              {
                type: "add",
                oldPos: 1,
                newPos: 1,
                items: [2],
              },
            ],
          },
        ])
      })

      it("should generate an array patch for an inserted object", () => {
        const aObject = { a: "a" }
        const cObject = { c: "c" }
        const old = {
          a: [aObject, cObject],
        }
        const latest = {
          a: [aObject, { b: "b" }, cObject],
        }

        const diff = deepDiff(old, latest)

        // console.log('***** arrays', diff);
        expect(diff.length).toStrictEqual(1)
        expect(diff).toStrictEqual([
          {
            key: "a",
            change: DIFF_STATUS_ARRAY_UPDATED,
            value: [
              {
                type: "add",
                oldPos: 1,
                newPos: 1,
                items: [{ b: "b" }],
              },
            ],
          },
        ])
      })
    })
  })

  describe("#patch()", () => {
    describe("when there are no differences", () => {
      it("should return the same object", () => {
        const oldObj = { a: 1 }
        const newObj = patchDeepDiff(oldObj, [])

        expect(newObj).toBe(oldObj)
      })
    })
    describe("when keys are updated", () => {
      let oldObj, newObj, diff

      beforeEach(() => {
        oldObj = { a: {}, b: {} }
        diff = [{ key: "a", change: DIFF_STATUS_KEYS_UPDATED, value: [] }]
        newObj = patchDeepDiff(oldObj, diff)
      })

      it("should copy the keys", () => {
        expect(newObj).not.toBe(oldObj)
      })

      it("should not copy unchanged values", () => {
        expect(newObj.a).toBe(oldObj.a)
        expect(newObj.b).toBe(oldObj.b)
      })

      it("should not modify the original object", () => {
        oldObj = { a: {}, b: 1 }
        const ref_oldObj = oldObj
        const ref_oldObj_a = oldObj.a
        const ref_oldObj_b = oldObj.b

        patchDeepDiff(oldObj, diff)
        expect(oldObj).toBe(ref_oldObj)
        expect(oldObj.a).toBe(ref_oldObj_a)
        expect(oldObj.b).toBe(ref_oldObj_b)
      })
    })
    describe("when values are updated", () => {
      let oldObj, newObj, diff

      beforeEach(() => {
        oldObj = { a: { b: 1 }, c: {} }
        diff = [
          {
            key: "a",
            change: DIFF_STATUS_KEYS_UPDATED,
            value: [
              { key: "b", change: DIFF_STATUS_UPDATED, value: 2 },
              { key: "d", change: DIFF_STATUS_UPDATED, value: 3 },
            ],
          },
        ]
        newObj = patchDeepDiff(oldObj, diff)
      })
      it("should copy the keys", () => {
        expect(newObj).not.toBe(oldObj)
        expect(newObj.a).not.toBe(oldObj.a)
      })
      it("should not copy unchanged values", () => {
        expect(newObj.c).toBe(oldObj.c)
      })
      it("should modify the updated values", () => {
        expect(newObj.a.b).toStrictEqual(2)
        expect(newObj.a.d).toStrictEqual(3)
      })
    })
    describe("when values are removed", () => {
      let oldObj, newObj, diff

      beforeEach(() => {
        oldObj = { a: { b: 1 }, c: {} }
        diff = [{ key: "c", change: DIFF_STATUS_REMOVED }]
        newObj = patchDeepDiff(oldObj, diff)
      })
      it("should copy the keys", () => {
        expect(newObj).not.toBe(oldObj)
      })
      it("should delete the removed values", () => {
        expect(newObj).not.toHaveProperty("c")
      })
      it("should not delete the other values", () => {
        expect(newObj.a).toBe(oldObj.a)
      })
      it("should not modify the original object", () => {
        expect(oldObj).toHaveProperty("c")
      })
    })

    describe("when arrays are updated", () => {
      const oldObj = {
        a: [1],
      }

      it("should append the value", () => {
        const diff = [
          {
            key: "a",
            change: DIFF_STATUS_ARRAY_UPDATED,
            value: [
              {
                type: "add",
                oldPos: 1,
                newPos: 1,
                items: [2],
              },
            ],
          },
        ]

        const newObj = patchDeepDiff(oldObj, diff)

        expect(newObj).toStrictEqual({ a: [1, 2] })
      })
    })
  })

  describe("round trips", () => {
    it("a simple array item append", () => {
      const oldObj = { a: [1] }
      const newObj = { a: [1, 2] }

      const result = patchDeepDiff(oldObj, deepDiff(oldObj, newObj))

      expect(result).toStrictEqual(newObj)
    })
  })

  describe("#makeDiff", () => {
    it("should return a diff strategy function that uses the provided shouldContinue param", () => {
      const shouldContinue = sinon.spy(() => true)
      const diffStrategy = makeDiff(shouldContinue)

      expect(shouldContinue.callCount).toStrictEqual(0)
      diffStrategy({ a: { b: 1 } }, { a: { b: 2 } })
      expect(shouldContinue.callCount).toBeGreaterThan(0)
    })
  })
})
