import { router, protectedProcedure } from "../init";

export const graphRouter = router({
  /** 1 DB round trip. Notes, links and themes for the note map; never note content. */
  get: protectedProcedure.query(({ ctx }) => ctx.repo.graph.get()),
});
