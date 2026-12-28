import "jsr:@supabase/functions-js/edge-runtime.d.ts";

Deno.serve((_req: Request) => {
  return Response.json(
    { error: "Marketplace payments have been removed from OMNIHUB." },
    { status: 410 }
  );
});
