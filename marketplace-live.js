(() => {
  const sb=window.omniSupabase,root=document.getElementById('marketplace');if(!sb||!root)return;
  const $=id=>document.getElementById(id),list=$('omniMarketList'),detail=$('omniMarketDetail'),search=$('omniMarketSearch'),category=$('omniMarketCategory'),sort=$('omniMarketSort'),count=$('omniMarketCount');
  let user=null,products=[],categories=[],favorites=new Set(),stores=new Map(),images=new Map(),channel=null,activeTab='browse',selected=null,isModerator=false,reports=[];
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const toast=m=>window.toast?.(m);
  const money=(v,c='PHP')=>new Intl.NumberFormat('en-PH',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(v||0));
  const modal=(title,html,label,fn)=>{const back=$('modalBackdrop'),t=$('modalTitle'),b=$('modalBody'),a=$('modalActions');t.textContent=title;b.innerHTML=html;a.replaceChildren();const cancel=document.createElement('button');cancel.className='soft-btn';cancel.textContent='Cancel';cancel.onclick=()=>back.classList.remove('open');const ok=document.createElement('button');ok.className='primary';ok.textContent=label;ok.onclick=async()=>{ok.disabled=true;try{await fn();}catch(e){toast(e.message||'Action failed.');}finally{ok.disabled=false;}};a.append(cancel,ok);back.classList.add('open');};
  const close=()=>$('modalBackdrop').classList.remove('open');
  async function load(){
    if(!user){products=[];favorites.clear();list.innerHTML='<div class="empty-state">Sign in to browse the marketplace.</div>';detail.innerHTML='<div class="empty-state">Sign in to view listings, save favorites, and contact sellers.</div>';count.textContent='Sign in required';return;}
    const [c,p,f,s,m]=await Promise.all([
      sb.from('marketplace_categories').select('id,name,slug').order('sort_order'),
      sb.from('marketplace_products').select('id,seller_id,category_id,title,description,price,currency,condition,location,status,created_at').eq('status','active').order('created_at',{ascending:false}).limit(100),
      sb.from('marketplace_favorites').select('product_id').eq('user_id',user.id),
      sb.from('marketplace_stores').select('seller_id,store_name,slug,description,location')
    ]);
    for(const r of [c,p,f,s])if(r.error)throw r.error;
    categories=c.data||[];products=p.data||[];favorites=new Set((f.data||[]).map(x=>x.product_id));stores=new Map((s.data||[]).map(x=>[x.seller_id,x]));
    category.innerHTML='<option value="">All categories</option>'+categories.map(x=>'<option value="'+x.id+'">'+esc(x.name)+'</option>').join('');
    await loadImages();render();if(selected&&products.some(x=>x.id===selected))await openProduct(selected);else if(products.length)await openProduct(products[0].id);else detail.innerHTML='<div class="empty-state">No active listings yet. Be the first to open a storefront and list a product.</div>';
    count.textContent=products.length+' listings';
  }
  async function loadImages(){
    images.clear();if(!products.length)return;
    const r=await sb.from('marketplace_product_images').select('id,product_id,object_path,alt_text,sort_order').in('product_id',products.map(x=>x.id)).order('sort_order');
    if(r.error)throw r.error;
    for(const row of r.data||[]){const u=await sb.storage.from('marketplace-media').createSignedUrl(row.object_path,3600);if(!u.error){const arr=images.get(row.product_id)||[];arr.push({...row,url:u.data.signedUrl});images.set(row.product_id,arr);}}
  }
  function filtered(){
    const q=(search.value||'').trim().toLowerCase(),cat=category.value;
    let rows=products.filter(p=>(!cat||p.category_id===cat)&&(!q||(p.title+' '+p.description+' '+p.location).toLowerCase().includes(q)));
    if(activeTab==='favorites')rows=rows.filter(p=>favorites.has(p.id));
    if(activeTab==='mine')rows=rows.filter(p=>p.seller_id===user.id);
    if(sort.value==='price_asc')rows.sort((a,b)=>a.price-b.price);else if(sort.value==='price_desc')rows.sort((a,b)=>b.price-a.price);else if(sort.value==='oldest')rows.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));
    return rows;
  }
  function render(){
    const rows=filtered();count.textContent=rows.length+' listings';
    list.innerHTML=rows.length?rows.map(p=>{const img=images.get(p.id)?.[0]?.url,store=stores.get(p.seller_id);return '<article class="omni-market-card" data-market-card="'+p.id+'"><button class="omni-market-image" data-market-open="'+p.id+'">'+(img?'<img src="'+esc(img)+'" alt="">':'<span>◇</span>')+'</button><div class="omni-market-card-body"><div class="omni-market-card-title">'+esc(p.title)+'</div><b class="omni-market-price">'+money(p.price,p.currency)+'</b><small>'+esc(store?.store_name||'Seller')+' · '+esc(p.location||'Location not set')+'</small><div class="omni-market-card-actions"><button type="button" data-market-open="'+p.id+'">View listing</button><button type="button" data-market-fav="'+p.id+'" aria-label="Toggle favorite">'+(favorites.has(p.id)?'♥':'♡')+'</button></div></div></article>';}).join(''):'<div class="empty-state">No listings match these filters.</div>';
  }
  async function openProduct(id){
    selected=id;const p=products.find(x=>x.id===id);if(!p)return;
    const imgs=images.get(id)||[],store=stores.get(p.seller_id)||{};
    detail.innerHTML='<div class="empty-state">Loading listing…</div>';
    const pr=await sb.from('profiles').select('display_name,username,avatar_url').eq('id',p.seller_id).maybeSingle();if(pr.error)throw pr.error;
    const seller=pr.data||{},own=p.seller_id===user.id;
    detail.innerHTML='<div class="omni-market-detail"><div class="omni-market-gallery">'+(imgs.length?imgs.map((x,i)=>'<img src="'+esc(x.url)+'" alt="'+esc(x.alt_text||p.title)+'" class="'+(i===0?'selected':'')+'" data-market-gallery="'+i+'">').join(''):'<div class="omni-market-placeholder">◇</div>')+'</div><div class="omni-market-detail-body"><span class="omni-market-chip">'+esc(categories.find(c=>c.id===p.category_id)?.name||'Other')+'</span><h2>'+esc(p.title)+'</h2><div class="omni-market-detail-price">'+money(p.price,p.currency)+'</div><p>'+esc(p.description)+'</p><div class="omni-market-meta">'+esc(p.condition.replace('_',' '))+' · '+esc(p.location||'Location not set')+'</div><div class="omni-market-seller"><b>'+esc(store.store_name||seller.display_name||seller.username||'OmniHub seller')+'</b><small>@'+esc(seller.username||'seller')+' · '+esc(store.location||p.location||'')+'</small><p>'+esc(store.description||'Seller on OmniHub Marketplace.')+'</p></div><div class="omni-market-detail-actions">'+(own?'<button type="button" data-market-edit="'+p.id+'">Edit listing</button><button type="button" data-market-status="'+p.id+'">Mark sold</button>':'<button type="button" data-market-inquire="'+p.id+'">Message seller</button><button type="button" data-market-fav="'+p.id+'">'+(favorites.has(p.id)?'♥ Saved':'♡ Save')+'</button>')+'<button type="button" data-market-report="'+p.id+'">Report</button></div></div></div>';
  }
  async function ensureStore(){
    const r=await sb.from('marketplace_stores').select('*').eq('seller_id',user.id).maybeSingle();if(r.error)throw r.error;
    const s=r.data||{},slugify=v=>v.toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60);
    modal('Your storefront','<label>Store name</label><input id="marketStoreName" maxlength="80" value="'+esc(s.store_name||'')+'" placeholder="My Store"><label>Store URL slug</label><input id="marketStoreSlug" maxlength="60" value="'+esc(s.slug||'')+'" placeholder="my-store"><label>About your store</label><textarea id="marketStoreDesc" maxlength="2000">'+esc(s.description||'')+'</textarea><label>Location</label><input id="marketStoreLocation" maxlength="160" value="'+esc(s.location||'')+'" placeholder="City, region">','Save storefront',async()=>{const name=$('marketStoreName').value.trim(),slug=slugify($('marketStoreSlug').value||name);if(name.length<2||!slug){toast('Enter a valid store name and URL.');return;}const payload={seller_id:user.id,store_name:name,slug,description:$('marketStoreDesc').value.trim(),location:$('marketStoreLocation').value.trim()};const q=await sb.from('marketplace_stores').upsert(payload,{onConflict:'seller_id'});if(q.error)throw q.error;close();toast('Storefront saved.');await load();});
  }
  async function createProduct(existing){
    const p=existing||{},cats=categories.map(c=>'<option value="'+c.id+'" '+(c.id===p.category_id?'selected':'')+'>'+esc(c.name)+'</option>').join('');
    modal(existing?'Edit listing':'Create listing','<label>Product title</label><input id="marketTitle" maxlength="120" value="'+esc(p.title||'')+'" placeholder="What are you selling?"><label>Category</label><select id="marketCat">'+cats+'</select><label>Price (PHP)</label><input id="marketPrice" type="number" min="0" step="0.01" value="'+esc(p.price??'')+'" placeholder="0.00"><label>Condition</label><select id="marketCondition">'+['new','like_new','good','fair','for_parts'].map(x=>'<option value="'+x+'" '+((p.condition||'new')===x?'selected':'')+'>'+x.replace('_',' ')+'</option>').join('')+'</select><label>Description</label><textarea id="marketDescription" maxlength="5000" placeholder="Describe the product, what is included, and its condition.">'+esc(p.description||'')+'</textarea><label>Location</label><input id="marketLocation" maxlength="160" value="'+esc(p.location||'')+'" placeholder="City, region"><label>Product photos (up to 6, 8 MB each)</label><input id="marketFiles" type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple>','Save listing',async()=>{const title=$('marketTitle').value.trim(),price=Number($('marketPrice').value),category_id=$('marketCat').value;if(title.length<3||!category_id||!Number.isFinite(price)||price<0){toast('Complete the title, category, and valid price.');return;}let productId=p.id;const payload={seller_id:user.id,category_id,title,description:$('marketDescription').value.trim(),price,currency:'PHP',condition:$('marketCondition').value,location:$('marketLocation').value.trim(),status:'active'};const q=existing?await sb.from('marketplace_products').update(payload).eq('id',p.id).select('id').single():await sb.from('marketplace_products').insert(payload).select('id').single();if(q.error)throw q.error;productId=q.data.id;
      const files=Array.from($('marketFiles').files||[]).slice(0,6);for(const f of files){if(f.size>8*1024*1024)throw new Error(f.name+' exceeds 8 MB.');if(!['image/jpeg','image/png','image/webp','image/avif'].includes(f.type))throw new Error('Unsupported image type: '+f.name);const ext=f.type.split('/')[1].replace('jpeg','jpg'),path=user.id+'/'+productId+'/'+crypto.randomUUID()+'.'+ext;const up=await sb.storage.from('marketplace-media').upload(path,f,{contentType:f.type,upsert:false});if(up.error)throw up.error;const ins=await sb.from('marketplace_product_images').insert({product_id:productId,seller_id:user.id,object_path:path,alt_text:title,sort_order:files.indexOf(f)});if(ins.error)throw ins.error;}
      close();toast('Listing saved.');await load();await openProduct(productId);
    });
  }
  function inquire(id){modal('Message seller','<label>Your message</label><textarea id="marketInquiry" maxlength="2000" placeholder="Hi! Is this item still available?"></textarea>','Send inquiry',async()=>{const message=$('marketInquiry').value.trim();if(!message)throw new Error('Write a message first.');const p=products.find(x=>x.id===id);const r=await sb.from('marketplace_inquiries').insert({product_id:id,buyer_id:user.id,seller_id:p.seller_id,message});if(r.error)throw r.error;close();toast('Inquiry sent to seller.');});}
  function report(id){modal('Report listing','<label>Reason</label><select id="marketReportReason"><option value="prohibited">Prohibited item</option><option value="misleading">Misleading listing</option><option value="counterfeit">Counterfeit item</option><option value="spam">Spam</option><option value="harassment">Harassment</option><option value="other">Other</option></select><label>Details</label><textarea id="marketReportDetails" maxlength="2000" placeholder="Tell moderators what happened."></textarea>','Submit report',async()=>{const r=await sb.from('marketplace_reports').insert({reporter_id:user.id,product_id:id,reason:$('marketReportReason').value,details:$('marketReportDetails').value.trim()});if(r.error)throw r.error;close();toast('Report submitted for review.');});}
  async function toggleFavorite(id){if(favorites.has(id)){const r=await sb.from('marketplace_favorites').delete().eq('user_id',user.id).eq('product_id',id);if(r.error)throw r.error;favorites.delete(id);}else{const p=products.find(x=>x.id===id);if(p?.seller_id===user.id)throw new Error('You cannot favorite your own listing.');const r=await sb.from('marketplace_favorites').insert({user_id:user.id,product_id:id});if(r.error)throw r.error;favorites.add(id);}render();if(selected===id)await openProduct(id);}
  root.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;try{
    if(b.dataset.marketTab){activeTab=b.dataset.marketTab;root.querySelectorAll('[data-market-tab]').forEach(x=>x.classList.toggle('active',x===b));render();return;}\n    if(b.dataset.marketReview){const rr=await sb.from('marketplace_reports').update({status:b.dataset.marketReviewStatus}).eq('id',b.dataset.marketReview);if(rr.error)throw rr.error;toast('Report updated.');await load();if(isModerator){activeTab='moderation';root.querySelectorAll('[data-market-tab]').forEach(x=>x.classList.toggle('active',x.dataset.marketTab==='moderation'));render();}return;}
    if(b.dataset.marketOpen){await openProduct(b.dataset.marketOpen);return;}
    if(b.dataset.marketFav){await toggleFavorite(b.dataset.marketFav);return;}
    if(b.dataset.marketInquire){inquire(b.dataset.marketInquire);return;}
    if(b.dataset.marketReport){report(b.dataset.marketReport);return;}
    if(b.dataset.marketEdit){createProduct(products.find(x=>x.id===b.dataset.marketEdit));return;}
    if(b.dataset.marketStatus){const r=await sb.from('marketplace_products').update({status:'sold'}).eq('id',b.dataset.marketStatus);if(r.error)throw r.error;toast('Listing marked sold.');await load();return;}
    if(b.dataset.marketGallery!==undefined){detail.querySelectorAll('[data-market-gallery]').forEach(x=>x.classList.toggle('selected',x===b));return;}
  }catch(err){toast(err.message||'Marketplace action failed.');}});
  $('omniMarketCreate')?.addEventListener('click',()=>createProduct());
  $('omniMarketStore')?.addEventListener('click',()=>ensureStore().catch(e=>toast(e.message)));
  $('omniMarketSearch')?.addEventListener('input',render);$('omniMarketCategory')?.addEventListener('change',render);$('omniMarketSort')?.addEventListener('change',render);
  function connect(){if(channel)sb.removeChannel(channel);channel=sb.channel('omni-marketplace').on('postgres_changes',{event:'*',schema:'public',table:'marketplace_products'},()=>load().catch(e=>toast(e.message))).on('postgres_changes',{event:'*',schema:'public',table:'marketplace_favorites',filter:'user_id=eq.'+user.id},()=>load().catch(e=>toast(e.message))).on('postgres_changes',{event:'*',schema:'public',table:'marketplace_inquiries',filter:'seller_id=eq.'+user.id},()=>toast('You have a marketplace inquiry.')).subscribe();}
  async function sync(session){user=session?.user||null;selected=null;await load();if(user)connect();else if(channel){sb.removeChannel(channel);channel=null;}}
  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>sync(session).catch(e=>toast(e.message)),0));
  sb.auth.getSession().then(({data})=>sync(data.session)).catch(e=>toast(e.message));
})();