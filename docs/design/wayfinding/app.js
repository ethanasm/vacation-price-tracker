/* Wayfinding mockups. One document renders every screen and state for web and for the native app.
   Address: app.html#<platform>-<screen>-<state>-<theme>, for example #web-trips-data-light or #ios-trip-booked-dark. */
(function(){
  var ICONS={
    back:'<path d="M15 5l-7 7 7 7"/>',fwd:'<path d="M9 5l7 7-7 7"/>',refresh:'<path d="M20 12a8 8 0 1 1-2.500-5.800"/><path d="M20 4v5h-5"/>',
    more:'<circle cx="5" cy="12" r="1.200"/><circle cx="12" cy="12" r="1.200"/><circle cx="19" cy="12" r="1.200"/>',
    plane:'<path d="M3 13l18-8-6 16-3-6z"/><path d="M12 15l3-4"/>',
    bed:'<path d="M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6"/><path d="M3 15h18"/><path d="M6 10V7a1 1 0 0 1 1-1h4v4"/><path d="M3 18v2M21 18v2"/>',
    down:'<path d="M12 5v14M6 13l6 6 6-6"/>',up:'<path d="M12 19V5M6 11l6-6 6 6"/>',right:'<path d="M4 12h16M14 6l6 6-6 6"/>',
    chev:'<path d="M6 9l6 6 6-6"/>',chevup:'<path d="M6 15l6-6 6 6"/>',check:'<path d="M5 12.500l4.500 4.500L19 7.500"/>',
    swap:'<path d="M4 9h15M15 5l4 4-4 4"/><path d="M20 16H5M9 12l-4 4 4 4"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.900 4.900l1.400 1.400M17.700 17.700l1.400 1.400M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400"/>',
    moon:'<path d="M20 14.500A8 8 0 1 1 9.500 4a6.500 6.500 0 0 0 10.500 10.500z"/>',auto:'<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    plus:'<path d="M12 5v14M5 12h14"/>',trash:'<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    edit:'<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',chat:'<path d="M4 5h16v11H9l-5 4z"/>',send:'<path d="M4 12l16-8-6 16-3-7z"/>',
    eyeoff:'<path d="M3 3l18 18"/><path d="M10.600 6.200A9.500 9.500 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-2.600 3.100M6.300 7.700A15 15 0 0 0 3 12s4 6 9 6a8.600 8.600 0 0 0 3.300-.700"/>',
    x:'<path d="M6 6l12 12M18 6L6 18"/>',gear:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M5.600 18.400l2.100-2.100M16.300 7.700l2.100-2.100"/>',
    clock:'<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>',alert:'<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.500"/>',
    cal:'<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',pin:'<path d="M12 21s7-6.200 7-11a7 7 0 0 0-14 0c0 4.800 7 11 7 11z"/><circle cx="12" cy="10" r="2.500"/>',
    out:'<path d="M10 4H5v16h5"/><path d="M14 8l4 4-4 4M18 12H9"/>',undo:'<path d="M8 5L4 9l4 4"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    pause:'<path d="M8 5v14M16 5v14"/>',play:'<path d="M7 5l12 7-12 7z"/>',wrench:'<path d="M14.500 6.500a4 4 0 0 0 5 5L11 20l-3 1-1-1 1-3 8.500-8.500"/>',
    mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',shield:'<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/><path d="M9 9l6 6M15 9l-6 6"/>',
    bell:'<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20h4"/>',star:'<path d="M12 4l2.400 5 5.600.700-4.100 3.800 1.100 5.500L12 16.300 7 19l1.100-5.500L4 9.700 9.600 9z"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',dots:'<path d="M5 12h.010M12 12h.010M19 12h.010"/>'
  };
  function ic(n,c){return '<svg class="i'+(c?' '+c:'')+'" viewBox="0 0 24 24" aria-hidden="true">'+ICONS[n]+'</svg>';}
  function chip(k,t,i){return '<span class="chip '+k+'">'+(i?ic(i):'')+t+'</span>';}
  function btn(label,o){o=o||{};return '<button class="btn'+(o.c?' '+o.c:'')+'"'+(o.dis?' disabled':'')+'>'+(o.i?ic(o.i,o.spin?'spin':''):'')+label+(o.end?ic(o.end):'')+'</button>';}
  function pict(i,c){return '<span class="pict'+(c?' '+c:'')+'">'+ic(i)+'</span>';}
  function sw(label,on){return '<button class="sw" role="switch" aria-checked="'+(on?'true':'false')+'"><i></i>'+label+'</button>';}
  function cb(label,on){return '<span class="cb'+(on?' on':'')+'"><i>'+(on?ic('check'):'')+'</i>'+label+'</span>';}
  function fld(label,val,o){o=o||{};
    return '<label class="fld'+(o.err?' err':'')+(o.off?' off':'')+'"><span class="l">'+label+'</span><span class="inp'+(o.ph?' ph':'')+'">'+(o.pre||'')+'<span class="v">'+val+'</span>'+(o.end?'<span class="end">'+ic(o.end)+'</span>':'')+(o.pop||'')+'</span>'+
      (o.err?'<span class="e">'+o.err+'</span>':'')+(o.hint?'<span class="h">'+o.hint+'</span>':'')+'</label>';}
  function sel(label,val,o){o=o||{};o.end='chev';return fld(label,val,o);}
  function itag(t){return '<span class="itag">'+t+'<button aria-label="Remove '+t+'">'+ic('x')+'</button></span>';}
  function dialog(title,body,acts){return '<div class="scrim"><div class="dialog" role="alertdialog" aria-label="'+title+'"><h2>'+title+'</h2>'+body+'<div class="acts">'+acts+'</div></div></div>';}
  function sheet(title,body){return '<div class="scrim sheet"><div class="sheetp" role="dialog" aria-label="'+title+'"><h2>'+title+'</h2>'+body+'</div></div>';}
  function toast(t,s){return '<div class="toast" role="status"><div><b>'+t+'</b><span>'+s+'</span></div><button class="btn quiet">Close</button></div>';}
  function sk(w,h){return '<div class="sk" style="width:'+w+';height:'+(h||16)+'px"></div>';}

  var P='web';
  /* ================= chrome ================= */
  var THEME_MENU='<div class="menu" role="menu"><button>'+ic('sun')+'Light</button><button>'+ic('moon')+'Dark</button><button class="cur">'+ic('auto')+'Auto'+ic('check')+'</button></div>';
  var ACCT_MENU='<div class="menu" role="menu"><div class="mh">sam.rivera@example.com</div><button>'+ic('gear')+'Settings</button><button>'+ic('out')+'Sign out</button></div>';
  function webTop(open){
    return '<div class="top"><div class="brand"><span class="pict sm">'+ic('plane')+'</span><span class="c-hide">Price Tracker</span></div><div class="rg">'+
      '<span class="anchor"><button class="btn quiet">'+ic('sun')+'<span class="c-hide">Theme:</span>Auto'+ic('chev')+'</button>'+(open==='theme'?THEME_MENU:'')+'</span>'+
      '<span class="anchor"><button class="btn quiet"><span class="av">SR</span><span class="c-hide">Good evening, Sam</span>'+ic('chev')+'</button>'+(open==='account'?ACCT_MENU:'')+'</span></div></div>';
  }
  function iosStatus(){return '<div class="status"><span>9:41</span><span>5G<i></i></span></div>';}
  function iosTop(back){
    return '<div class="top">'+(back?'<button class="btn quiet" style="padding-left:4px">'+ic(back==='Close'?'x':'back')+back+'</button>':'<div class="brand"><span class="pict sm">'+ic('plane')+'</span>Price Tracker</div>')+
      '<button class="btn quiet">'+ic('gear')+'Settings</button></div>';
  }
  function band(inner,o){o=o||{};
    if(P==='ios') return iosStatus()+'<header class="band">'+iosTop(o.back)+inner+'</header>';
    return '<header class="band">'+webTop(o.open)+inner+'</header>';
  }
  function tabbar(cur){
    return '<nav class="tabbar" aria-label="Tabs"><a href="#"'+(cur==='trips'?' aria-current="page"':'')+'>'+pict('plane')+'Trips</a><a href="#"'+(cur==='chat'?' aria-current="page"':'')+'>'+pict('chat')+'Chat</a></nav>';
  }

  /* ================= data ================= */
  var TRIPS=[
    {n:'Hawaii Longer',o:'SFO',d:'KOA',rt:1,dt:'Dec 20 to 26',t:'$4,187',chips:''},
    {n:'Tokyo cherry blossoms with Mom and Dad',o:'SFO',d:'HND',rt:1,dt:'Mar 27 to Apr 5',t:'$2,140',chips:chip('done','Flights bought','check')},
    {n:'Lisbon long weekend',o:'JFK',d:'LIS',rt:1,dt:'Feb 12 to 16',t:'$1,486',chips:chip('learn','Paused','pause')},
    {n:'Denver, one way for the move',o:'SFO',d:'DEN',rt:0,dt:'Jan 9',t:'$212',chips:chip('warn','Stale','clock')},
    {n:'Cabo wedding',o:'LAX',d:'SJD',rt:1,dt:'Jan 22 to 26',t:'$2,318',lab:'Booked',chips:chip('done','Flights bought','check')+chip('done','Hotel booked','check')}
  ];
  var ROW_MENU='<div class="menu" role="menu"><button>'+ic('refresh')+'Refresh</button><button>'+ic('pause')+'Pause</button><button>'+ic('edit')+'Edit</button><hr><button class="danger">'+ic('trash')+'Delete</button></div>';
  function tripRow(t,menu){
    return '<div class="row">'+pict(t.lab?'check':'plane')+
      '<div class="codes"><span>'+t.o+'</span>'+ic(t.rt?'swap':'right')+'<span>'+t.d+'</span></div>'+
      '<div class="main"><a class="tname" href="#">'+t.n+'</a>'+t.chips+'</div>'+
      '<div class="dates">'+t.dt+'</div>'+
      '<div class="total">'+(t.lab?'<small>'+t.lab+'</small>':'')+'<b class="num">'+t.t+'</b></div>'+
      '<span class="anchor">'+btn('Actions',{end:'chev'})+(menu?ROW_MENU:'')+'</span></div>';
  }
  function spark(pts,tone){
    var w=88,h=30,mn=Math.min.apply(0,pts),mx=Math.max.apply(0,pts),r=(mx-mn)||1;
    var xy=pts.map(function(v,i){return [3+i*(w-8)/(pts.length-1),4+(1-(v-mn)/r)*(h-8)];});
    var d=xy.map(function(p,i){return (i?'L':'M')+p[0].toFixed(1)+','+p[1].toFixed(1);}).join(' ');
    var l=xy[xy.length-1];
    return '<svg class="t-'+tone+'" viewBox="0 0 88 30" role="img" aria-label="Price trend"><path d="'+d+'" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><rect x="'+(l[0]-3).toFixed(1)+'" y="'+(l[1]-3).toFixed(1)+'" width="6" height="6" fill="currentColor"/></svg>';
  }
  function iside(label,c,line,sp){return '<div class="iside"><div class="r1"><small>'+label+'</small>'+c+'</div><div class="r2"><span class="num">'+line+'</span>'+sp+'</div></div>';}
  function insights(st){
    var body;
    if(st==='loading') body='<div class="insbody"><div class="panel">'+sk('40%')+'<div style="height:8px"></div>'+sk('100%')+'<div style="height:6px"></div>'+sk('80%')+'</div><div class="icards"><div class="panel">'+sk('60%')+'<div style="height:10px"></div>'+sk('100%',44)+'</div><div class="panel">'+sk('60%')+'<div style="height:10px"></div>'+sk('100%',44)+'</div></div></div>';
    else if(st==='failed') body='<div class="panel empty" style="padding:24px 16px">'+pict('alert','stop')+'<p>Couldn\'t load insights.</p>'+btn('Try again',{i:'refresh'})+'</div>';
    else body='<div class="insbody"><div class="sum"><small>AI summary</small>Hawaii Longer is at its lowest in three weeks, and the flights are doing most of the work. The Tokyo hotel has drifted up $80 since Monday.</div>'+
      '<div class="icards"><div class="panel icard"><div class="hd"><b>Hawaii Longer</b><span>Dec 20 to 26</span></div><p class="hl">A good time to book the pair.</p>'+
        iside('Cheapest flights',chip('low','Lowest in 21 days','down'),'$2,912, down $164 this week',spark([3210,3180,3240,3120,3076,3076,2990,2912],'low'))+
        iside('Cheapest hotel',chip('near','Near its low'),'$1,275, $35 above its low',spark([1310,1310,1340,1340,1295,1295,1240,1275],'low'))+'</div>'+
      '<div class="panel icard"><div class="hd"><b>Tokyo cherry blossoms with Mom and Dad</b><span>Mar 27 to Apr 5</span></div><p class="hl">The hotel is running high.</p>'+
        iside('Cheapest hotel',chip('above','Above usual','up'),'$2,140, up $80 since Monday',spark([1980,1990,1960,2010,2060,2060,2100,2140],'high'))+'</div></div></div>'+
      '<p class="note">Reads come from your own price history and Google\'s route fares. They describe the trend, not a forecast.</p>';
    return '<section class="ins"><div class="colh"><h2>Insights</h2></div>'+body+'</section>';
  }

  /* ================= assistant ================= */
  var HISTORY_MENU='<div class="menu left" role="menu"><div class="mh">Recent conversations</div><button>Pause the Lisbon trip<small>2 minutes ago</small></button><button>Hawaii price check<small>Yesterday</small></button><button>Untitled conversation<small>3 days ago</small></button></div>';
  function chatBody(st){
    var talk='<div class="msg me">Pause the Lisbon trip</div>'+
      '<div class="tool"><button aria-expanded="'+(st==='tool'?'true':'false')+'">'+ic('check','ok')+'Pause trip'+ic(st==='tool'?'chevup':'chev')+'</button>'+
        (st==='tool'?'<pre><b>Arguments</b>\n{ "trip_id": "2bd80c63", "name": "Lisbon long weekend" }\n\n<b>Result</b>\n{ "status": "paused", "trip": "Lisbon long weekend" }</pre>':'')+'</div>'+
      '<div class="msg ai">Paused <b>Lisbon long weekend</b>. Its price history stays, and you can resume it any time.</div>';
    if(st==='empty') return '<div class="empty" style="padding:36px 8px">'+pict('chat')+'<h2>Start a conversation</h2><p>Ask me to help you track vacation prices, create trips, or manage your travel alerts.</p></div>';
    if(st==='thinking') return talk+'<div class="msg me">What changed on Hawaii since the last check?</div><div class="msg ai" role="status">'+ic('dots')+' Thinking...</div>';
    if(st==='ratelimit') return talk+'<div class="msg me">What changed on Hawaii since the last check?</div><div class="msg ai" role="status">'+ic('clock')+' Rate limited by AI service. Retrying in 8s... (attempt 2/3)</div>';
    if(st==='failed') return talk+'<div class="msg me">What changed on Hawaii since the last check?</div><div class="msg ai bad"><b>Something went wrong</b><br>The assistant could not be reached.<div style="margin-top:8px">'+btn('Try again',{i:'refresh'})+'</div></div>';
    return talk+'<div class="msg me">What changed on Hawaii since the last check?</div><div class="msg ai">Your pick fell from $4,422 to $4,187, down 5.3%. The flights account for most of it.</div>';
  }
  function chatPanel(st){
    var has=st!=='empty';
    return '<aside class="chat"><div class="colh"><h2>Assistant</h2><div class="rg" style="gap:0">'+
      '<span class="anchor"><button class="btn quiet" style="padding:0 8px">History</button>'+(st==='history'?HISTORY_MENU:'')+'</span>'+
      '<button class="btn quiet" style="padding:0 8px">New</button>'+(has?'<button class="btn quiet" style="padding:0 8px">Clear</button>':'')+'<button class="btn quiet" style="padding:0 8px">Close</button></div></div>'+
      '<div class="panel chatp"><div class="msgs">'+chatBody(st)+'</div><div class="compose"><span class="inp ph">Ask me to track a trip...</span>'+btn('Send',{c:'pri',i:'send'})+'</div><small class="by">Powered by Groq</small></div></aside>';
  }

  /* ================= home ================= */
  function homeBand(st,open){
    var refreshing=st==='refreshing',none=st==='empty'||st==='loading'||st==='failed';
    return band('<div class="tt"><h1>Your trips</h1><div class="rg">'+
      btn(refreshing?'Refreshing 2/5...':'Refresh all',{i:'refresh',spin:refreshing,dis:refreshing||none})+btn('Delete all',{i:'trash',c:'danger',dis:none})+
      '<span class="x-hide" style="display:contents">'+btn(st==='chatclosed'?'Show chat':'Hide chat',{i:'chat'})+'</span>'+btn('New trip',{c:'pri',i:'plus'})+'</div></div>',{open:open});
  }
  function listSection(st){
    if(st==='loading') return '<section class="list"><div class="colh"><h2>Trips</h2></div>'+[1,2,3].map(function(){return '<div class="row" style="grid-template-columns:1fr;grid-template-areas:none">'+sk('45%',20)+sk('70%')+'</div>';}).join('')+'</section>';
    if(st==='empty') return '<section class="list"><div class="panel empty">'+pict('plane')+'<h2>No trips yet</h2><p>Create your first trip to start tracking prices.</p>'+btn('New trip',{c:'pri',i:'plus'})+'</div></section>';
    if(st==='failed') return '<section class="list"><div class="panel empty">'+pict('alert','stop')+'<h2>Failed to load trips</h2><p>We couldn\'t fetch your trips. Please try again.</p>'+btn('Retry',{i:'refresh'})+'</div></section>';
    return '<section class="list"><div class="colh"><h2>5 trips</h2><span>Last refreshed 2 hours ago, then daily at 6:00 AM</span></div>'+TRIPS.map(function(t,i){return tripRow(t,st==='rowmenu'&&i===0);}).join('')+'</section>';
  }
  function tripsWeb(st,chatSt){
    var none=st==='empty'||st==='failed', chat=st!=='chatclosed';
    var h=homeBand(st,st==='account'?'account':(st==='theme'?'theme':''));
    h+='<main class="page"><div class="home'+(chat?' chat-open':'')+(chatSt?' chat-sheet':'')+(none?' no-ins':'')+'">'+
      (none?'':insights(st==='loading'?'loading':(st==='insightsfailed'?'failed':'ok')))+listSection(st)+(chat?chatPanel(chatSt||'talk'):'')+'</div></main>';
    if(!chatSt) h+='<div class="chatfab">'+btn('Chat',{c:'pri',i:'chat'})+'</div>';
    if(st==='deleteall') h+=dialog('Delete all trips?','<p>This will permanently delete all 5 trips and their price history. This action cannot be undone.</p>',btn('Cancel')+btn('Delete all',{c:'pri danger',i:'trash'}));
    if(st==='chatclosed') h+=toast('Price updated for Hawaii Longer','New total: $4,187');
    if(st==='insightsfailed') h+=toast('Real-time updates disconnected','Price updates may be delayed');
    if(chatSt==='form') h+='<div class="scrim" style="z-index:21"></div><div class="drawer" role="dialog" aria-label="Complete trip details"><div class="ph2"><h2>Complete trip details</h2>'+btn('Close',{c:'quiet',i:'x'})+'</div><p style="color:var(--muted);margin:-8px 0 14px">Fill in the remaining details to create your trip.</p>'+
      formDetails('chat')+flightPrefs({open:1})+hotelPrefs({open:1,err:1})+'<div class="formacts">'+btn('Cancel')+btn('Create trip',{c:'pri',dis:1})+'</div></div>';
    return h;
  }
  function tripsIos(st){
    var none=st==='empty'||st==='failed';
    var h=band('<div class="tt"><h1>Trips</h1></div>');
    h+='<main class="page"><div class="home'+(none?' no-ins':'')+'">'+(none?'':insights(st==='loading'?'loading':'ok'));
    if(st==='loading') h+=listSection('loading');
    else if(st==='empty') h+='<section class="list"><div class="panel empty">'+pict('plane')+'<h2>No trips yet</h2><p>Create your first trip to start tracking prices.</p>'+btn('New trip',{c:'pri',i:'plus'})+'</div></section>';
    else if(st==='failed') h+='<section class="list"><div class="panel empty">'+pict('alert','stop')+'<h2>Couldn\'t load your trips</h2><p>Check your connection and try again.</p>'+btn('Try again',{i:'refresh'})+'</div></section>';
    else h+='<section class="list"><div class="colh"><h2>5 trips</h2><span>Pull down to refresh</span></div>'+TRIPS.map(function(t){return tripRow(t);}).join('')+'</section>';
    h+='</div></main><button class="btn pri fab">'+ic('plus')+'New trip</button>'+tabbar('trips');
    if(st==='actions') h+=sheet('Hawaii Longer','<div class="menu"><button>'+ic('refresh')+'Refresh</button><button>'+ic('pause')+'Pause</button><button>'+ic('edit')+'Edit</button><hr><button class="danger">'+ic('trash')+'Delete</button></div><div style="margin-top:10px">'+btn('Cancel',{c:'block'})+'</div>');
    if(st==='deleteone') h+=dialog('Delete trip?','<p>"Hawaii Longer" and all its price history will be permanently deleted.</p>',btn('Cancel')+btn('Delete',{c:'pri danger',i:'trash'}));
    return h;
  }
  function chatIos(st){
    var h=band('<div class="tt"><div><h1>Assistant</h1><small style="font-weight:700">Powered by Groq</small></div></div>');
    h+='<main class="page"><div class="chatpage narrow"><div class="msgs">';
    if(st==='empty') h+='<div class="empty" style="padding:36px 8px">'+pict('chat')+'<p>Ask about flights, hotels, or your tracked trips.</p></div>';
    else h+='<div class="msg me">Pause the Lisbon trip</div><div class="tool"><button>'+ic('wrench','ok')+'pause_trip</button></div><div class="msg ai" style="background:var(--surf)">Paused Lisbon long weekend. Its price history stays, and you can resume it any time.</div>'+
      '<div class="msg me">What changed on Hawaii since the last check?</div>'+(st==='failed'?'<div class="msg ai bad" style="background:var(--surf)">Something went wrong reaching the assistant. Please try again.</div>':'<div class="msg ai" style="background:var(--surf)">Your pick fell from $4,422 to $4,187, down 5.3%. The flights account for most of it.</div>');
    h+='</div>'+(st==='empty'?'<div class="quick"><button class="pill">Track a new trip</button><button class="pill">Cheapest week to Maui?</button><button class="pill">Show my alerts</button></div>':'')+
      '<div class="compose"><span class="inp ph">Ask anything…</span>'+btn('Send',{c:'pri',i:'send',dis:st==='empty'})+'</div></div></main>'+tabbar('chat');
    return h;
  }

  /* ================= trip ================= */
  var YS=[37.8,37.8,16.0,22.1,22.1,50.7,50.7,48.0,71.1,71.1,65.5,77.5,77.5,91.4,84.9,84.9,102.4,102.4,96.9,102.4,112.6,124.0];
  var TOT=YS.map(function(y){return 5356-(y-16)/108*1169;});
  var TOT_UP=TOT.slice(3).concat([4310,4460,4599]);
  var HOT=[1310,1310,1310,1310,1310,1310,1310,1310,1346,1346,1346,1346,1295,1295,1295,1295,1295,1240,1275,1275,1275,1275];
  var FLT=TOT.map(function(t,i){return t-HOT[i];});
  var ROUTE=[3320,3300,3350,3410,3380,3300,3260,3290,3240,3200,3230,3180,3150,3170,3120,3140,3090,3110,3060,3080,3040,3010];
  function money(v){return '$'+Math.round(v).toLocaleString('en-US');}
  function chartClass(){var w=window.innerWidth;return w<700?0:(w>=1100&&w<1400?2:1);}
  function chart(o){
    var K=chartClass(),C=K===0,a=o.series,W=[360,820,560][K],H=[230,260,250][K],L=C?50:58,R=C?10:16,T=24,B=30,MIN=o.min,MAX=o.max,n=a.length-1;
    function x(i){return L+i*(W-L-R)/n;} function y(v){return T+(1-(v-MIN)/(MAX-MIN))*(H-T-B);}
    function path(s){return s.map(function(v,i){return (i?'L':'M')+x(i).toFixed(1)+','+y(v).toFixed(1);}).join(' ');}
    var lo=Math.min.apply(0,a),hi=Math.max.apply(0,a),hiI=a.indexOf(hi),last=a[n];
    var s='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+o.label+'">';
    if(o.band) s+='<rect x="'+L+'" y="'+y(o.band[1])+'" width="'+(W-L-R)+'" height="'+(y(o.band[0])-y(o.band[1]))+'" fill="var(--soft)" opacity=".7"/>';
    o.ticks.forEach(function(v){
      s+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v)+'" y2="'+y(v)+'" stroke="var(--line)" stroke-width="2"/><text x="'+(L-8)+'" y="'+(y(v)+4)+'" text-anchor="end">'+money(v)+'</text>';
    });
    if(o.route) s+='<path d="'+path(o.route)+'" fill="none" stroke="var(--muted)" stroke-width="2" stroke-dasharray="6 5"/>';
    if(n) s+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y(lo)+'" y2="'+y(lo)+'" stroke="var(--go)" stroke-width="2" stroke-dasharray="2 6" stroke-linecap="round"/>';
    if(o.mark!=null){var mx=x(o.mark);s+='<line x1="'+mx+'" x2="'+mx+'" y1="'+T+'" y2="'+(H-B)+'" stroke="var(--ink)" stroke-width="2" stroke-dasharray="4 4"/><text x="'+(mx-8)+'" y="'+(T+10)+'" text-anchor="end" style="fill:var(--ink)">'+o.markLabel+'</text>';}
    s+='<path d="'+path(a)+'" fill="none" stroke="var(--ink)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>';
    s+='<rect x="'+(x(n)-7)+'" y="'+(y(last)-7)+'" width="14" height="14" rx="2" fill="'+(last<=lo?'var(--go)':'var(--ink)')+'"/>';
    if(n){s+='<text x="'+(L+10)+'" y="'+(y(lo)-8)+'" style="fill:var(--go)">Low, '+money(lo)+'</text>';
      s+='<text x="'+(x(hiI)+10)+'" y="'+(y(hi)-8)+'">High, '+money(hi)+'</text>';}
    (o.xl||(K!==1?[[0,'Nov 20'],[21,'Today']]:[[0,'Nov 20'],[7,'Nov 27'],[14,'Dec 4'],[21,'Today']])).forEach(function(p,i,all){
      s+='<text x="'+x(p[0])+'" y="'+(H-9)+'" text-anchor="'+(i===0?'start':(i===all.length-1?'end':'middle'))+'">'+p[1]+'</text>';
    });
    return s+'</svg>';
  }
  function chartPanel(view,o){o=o||{};
    var head='<div class="chead"><h2>Price history</h2>'+(o.noSwitch?'':'<div class="seg" role="group" aria-label="Chart view"><button aria-pressed="'+(view==='total')+'">Total</button><button aria-pressed="'+(view==='flight')+'">Flight</button><button aria-pressed="'+(view==='hotel')+'">Hotel</button></div>');
    if(o.none) return '<section class="panel chartp">'+head+'</div><div class="empty" style="padding:40px 16px">'+pict('clock','mute')+'<p>No price history yet</p></div></section>';
    if(view==='flight') return '<section class="panel chartp">'+head+'<span class="now num">Now $2,912</span></div><div class="legend"><span><i></i>United, UA1457 + UA1718</span><span class="l2"><i></i>Route history, Google</span><span class="l3"><i></i>Typical for this route</span></div>'+
      chart({series:FLT,route:ROUTE,band:[2700,3600],min:2400,max:4400,ticks:[2500,3000,3500,4000],label:'Price of your flights over 21 days with Google\'s route history and typical range. Your flights fell from $4,046 to $2,912 today.'})+'</section>';
    if(view==='hotel') return '<section class="panel chartp">'+head+'<span class="now num">Now $1,275</span></div><div class="legend"><span><i></i>Outrigger Kona Resort &amp; Spa at Keauhou Bay</span></div>'+
      chart({series:HOT,min:1150,max:1400,ticks:[1200,1250,1300,1350],mark:o.mark,markLabel:'Flights bought, $2,912',label:'Price of your hotel over 21 days, between $1,240 and $1,346, now $1,275.'})+'</section>';
    if(o.above) return '<section class="panel chartp">'+head+'<span class="now num">Now $4,599</span></div>'+
      chart({series:TOT_UP,min:3800,max:5600,ticks:[4000,4500,5000,5500],label:'Total price over 21 days. It fell from a high of $5,356 to a low of $4,187, and is $4,599 today.'})+'</section>';
    return '<section class="panel chartp">'+head+'<span class="now num">Now $4,187</span></div>'+
      chart({series:TOT,min:3800,max:5600,ticks:[4000,4500,5000,5500],label:'Total price over 21 days. It fell from a high of $5,356 to $4,187 today, its lowest.'})+'</section>';
  }
  function verdict(kind,subject){
    subject=subject||'this pair';
    if(kind==='learn') return '<section class="verdict learn"><div class="vk"><span class="sq">'+ic('clock')+'</span>Still learning</div><h3>Tracking '+subject+' for 2 days.</h3><p>A verdict needs about 5 days of prices.</p><p class="vf">Pair range from your own tracking.</p></section>';
    if(kind==='above') return '<section class="verdict above"><div class="vk"><span class="sq">'+ic('up')+'</span>Above usual</div><h3>$412 above its low of $4,187.</h3>'+
      '<div class="gauge" style="--p:.35"><i></i></div><div class="gl"><span>Low $4,187</span><span>$4,599 today</span><span>High $5,356</span></div>'+
      '<p class="vr">Fares on this route are <b>typical</b> right now, usually $3,050 to $5,500. From Google Flights.</p><p class="vf">Pair range from your own tracking, since Nov 20.</p></section>';
    if(kind==='near') return '<section class="verdict near"><div class="vk"><span class="sq">'+ic('down')+'</span>Near its low</div><h3>$35 above its low of $1,240.</h3>'+
      '<div class="gauge" style="--p:.3"><i></i></div><div class="gl"><span>Low $1,240</span><span>$1,275 today</span><span>High $1,346</span></div><p class="vf">Hotel range from your own tracking, since Nov 20.</p></section>';
    return '<section class="verdict"><div class="vk"><span class="sq">'+ic('down')+'</span>Lowest in 21 days</div><h3>A good time to book '+subject+'.</h3>'+
      '<div class="gauge" style="--p:0"><i></i></div><div class="gl"><span>$4,187 today</span><span>$5,356 high since Nov 20</span></div>'+
      '<p class="vr">Fares on this route are <b>typical</b> right now, usually $3,050 to $5,500. From Google Flights.</p><p class="vf">Pair range from your own tracking.</p></section>';
  }
  function pickPanel(o){o=o||{};
    return '<section class="panel pick"><small>'+(o.label||'Your pick, flights and hotel')+'</small><b class="price num">'+(o.price||'$4,187')+'</b>'+
      (o.wait?'<p style="color:var(--muted);font-weight:700">Waiting for the first check.</p>':'<span class="delta'+(o.up?' up':'')+'">'+pict(o.up?'up':'down',o.up?'hold':'go')+(o.delta||'5.3% since the last check')+'</span>')+'</section>';
  }
  var SIDE_F='<div class="side">'+pict('plane')+'<div><small>Flights</small><b>United, 1 stop in LAX</b><small>UA1457 + UA1718 out, UA1719 + UA2831 back</small></div><span class="amt num">$2,912</span>'+btn('I bought these flights')+'</div>';
  var SIDE_H='<div class="side">'+pict('bed')+'<div><small>Hotel</small><b>Outrigger Kona Resort &amp; Spa at Keauhou Bay</b><small>6 nights, 1 room, $212.50 a night</small></div><span class="amt num">$1,275</span>'+btn('I booked this hotel')+'</div>';
  var REC_F='<div class="rec">'+pict('check','go')+'<p>Flights bought Dec 10, $2,912<small>UA1457 + UA1718 / UA1719 + UA2831</small></p>'+btn('Undo',{i:'undo'})+'</div>';
  var REC_H='<div class="rec">'+pict('check','go')+'<p>Hotel booked Dec 11, $1,275<small>Outrigger Kona Resort &amp; Spa at Keauhou Bay</small></p>'+btn('Undo',{i:'undo'})+'</div>';
  var FLIGHTS=[
    {c:'UA',n:'United',o:'Out 8:45 AM to 3:36 PM',b:'Back 11:52 PM to 1:09 PM',s:'1 stop, LAX',p:'$2,912'},
    {c:'AS',n:'Alaska',o:'Out 7:00 AM to 10:38 AM',b:'Back 12:48 PM to 8:05 PM',s:'Nonstop',non:1,p:'$3,386'},
    {c:'HA',n:'Hawaiian',o:'Out 9:10 AM to 3:55 PM',b:'Back 2:15 PM to 11:40 PM',s:'1 stop, HNL',p:'$3,512'},
    {c:'DL',n:'Delta, operated by Delta and SkyWest',o:'Out 6:00 AM to 1:12 PM',b:'Back 10:30 PM to 9:44 AM',s:'1 stop, LAX',p:'$3,790'},
    {c:'WN',n:'Southwest',o:'Out 6:25 AM to 4:50 PM',b:'Return included in price',s:'2 stops, HNL',p:'$3,904'}
  ];
  var HOTELS=[
    {n:'Outrigger Kona Resort & Spa at Keauhou Bay',st:'4 stars',pn:'$212 a night',p:'$1,275'},
    {n:'Courtyard by Marriott King Kamehameha\'s Kona Beach Hotel',st:'3 stars',pn:'$236 a night',p:'$1,416'},
    {n:'Royal Kona Resort',st:'3 stars',pn:'$249 a night',p:'$1,494'},
    {n:'Fairmont Orchid, Hawaii',st:'5 stars',pn:'$612 a night',p:'$3,672'}
  ];
  function leg(no,a,dur){return '<div class="leg"><b>'+no+'</b><span>'+a+'</span><span>'+dur+'</span></div>';}
  var UA_EXP='<div class="oexp"><h4>Outbound <span>8h 51m total</span></h4>'+leg('UA1457','SFO 8:45 AM to LAX 10:20 AM','1h 35m')+'<span class="lay">2h 05m layover in LAX</span>'+leg('UA1718','LAX 12:25 PM to KOA 3:36 PM','5h 11m')+
    '<h4>Return <span>11h 17m total</span></h4>'+leg('UA1719','KOA 11:52 PM to LAX 7:05 AM','5h 13m')+'<span class="lay">4h 30m layover in LAX</span>'+leg('UA2831','LAX 11:35 AM to SFO 1:09 PM','1h 34m')+
    btn('Remove from tracking',{i:'eyeoff'})+'</div>';
  function frow(f,i,exp){
    var on=i===0,open=on&&exp;
    return '<div class="orow'+(on?' on':'')+'" role="radio" aria-checked="'+on+'"><span class="rd"></span><span class="mono">'+f.c+'</span>'+
      '<div class="oair"><div class="nm"><b>'+f.n+'</b><span class="stop'+(f.non?' non':'')+'">'+f.s+'</span>'+(on?'<span class="tag">Your pick</span>':'')+'</div><small>'+f.o+'</small><small>'+f.b+'</small></div>'+
      '<b class="oamt num">'+f.p+'</b>'+btn(open?'Hide':'Details',{c:'quiet',end:open?'chevup':'chev'})+(open?UA_EXP:'')+'</div>';
  }
  function hrow(h,i,exp){
    var on=i===0,open=on&&exp;
    return '<div class="orow'+(on?' on':'')+'" role="radio" aria-checked="'+on+'"><span class="rd"></span>'+pict('bed','sm mute')+
      '<div class="oair"><div class="nm"><b>'+h.n+'</b>'+(on?'<span class="tag">Your pick</span>':'')+'</div><small>'+h.st+', '+h.pn+'</small></div>'+
      '<b class="oamt num">'+h.p+'<small>6 nights</small></b>'+btn(open?'Hide':'Details',{c:'quiet',end:open?'chevup':'chev'})+
      (open?'<div class="oexp"><p>'+h.n+', '+h.st+'. '+h.pn+', '+h.p+' for 6 nights and 1 room.</p>'+btn('Remove from tracking',{i:'eyeoff'})+'</div>':'')+'</div>';
  }
  function offers(o){o=o||{};
    var h='<section class="panel offers">';
    if(P==='ios'){
      if(o.side!=='hotel') h+='<div class="ph2"><h2>Flights</h2><span style="color:var(--muted);font-size:13.5px">5 tracked</span></div>'+(o.fetch?fetching('flight'):FLIGHTS.slice(0,4).map(function(f,i){return frow(f,i,o.exp);}).join('')+'<div class="more">'+btn('Show 1 more',{end:'chev'})+'</div>');
      if(o.side!=='flight') h+='<div class="ph2"><h2>Hotels</h2><span style="color:var(--muted);font-size:13.5px">4 tracked</span></div>'+(o.fetch?fetching('hotel'):HOTELS.map(function(x,i){return hrow(x,i,o.exp&&o.side==='hotel');}).join(''));
      return h+'</section>';
    }
    var tab=o.tab||'flights';
    if(o.side) h+='<div class="ph2" style="margin-bottom:6px"><h2>'+(o.side==='hotel'?'Hotels':'Flights')+'</h2></div>';
    else h+='<div class="tabs" role="tablist"><button role="tab" aria-selected="'+(tab==='flights')+'">'+ic('plane')+'Flights</button><button role="tab" aria-selected="'+(tab==='hotels')+'">'+ic('bed')+'Hotels</button></div>';
    if(o.side==='hotel'||tab==='hotels') h+=(o.fetch?fetching('hotel'):'<div style="height:8px"></div>'+HOTELS.map(function(x,i){return hrow(x,i,o.exp);}).join(''));
    else h+='<div class="sort">Sort by<button aria-pressed="false">Airline</button><button aria-pressed="false">Time</button><button aria-pressed="false">Stops</button><button aria-pressed="true">Price'+ic('up')+'</button></div>'+
      (o.fetch?fetching('flight'):FLIGHTS.map(function(f,i){return frow(f,i,o.exp);}).join(''));
    return h+'</section>';
  }
  function fetching(k){return '<div class="empty" style="padding:32px 16px">'+ic('refresh','spin')+'<p>Fetching latest '+k+' prices…</p></div>';}
  function tripBand(st){
    var paused=st==='paused',booked=st==='booked',busy=st==='fresh';
    var title='<div><h1 class="name">Hawaii Longer</h1><div class="od"><span>SFO</span>'+ic('swap')+'<span>KOA</span></div><div class="facts"><span>Dec 20 to 26</span><span>6 nights</span><span>2 adults</span></div></div>';
    if(P==='ios') return band('<div class="tt">'+title+'<div class="rg">'+(paused?chip('learn','Paused','pause'):'')+(booked?'':btn(busy?'Refreshing':'Refresh',{i:'refresh',spin:busy,dis:busy}))+'</div></div>',{back:'Trips'});
    return band('<div class="tt"><div><div class="backrow">'+btn('Trips',{c:'quiet',i:'back'})+'</div>'+title+'</div>'+
      '<div class="rg tacts">'+sw(paused?'Tracking paused':'Tracking on',!paused)+(booked?'':btn(busy?'Refreshing':'Refresh',{i:'refresh',spin:busy,dis:busy}))+btn('Edit',{i:'edit'})+btn('Delete',{i:'trash',c:'danger'})+'</div></div>');
  }
  function markForm(kind){
    var f=kind==='hotel';
    return '<div class="fg">'+fld(f?'Hotel':'Flights',f?'Outrigger Kona Resort &amp; Spa at Keauhou Bay':'UA1457 + UA1718 / UA1719 + UA2831')+
      '<div class="fg c2" style="grid-template-columns:1fr 1fr">'+fld('Paid',f?'1,275':'2,912',{pre:'<b>$</b>'})+fld('Date','Dec 11, 2026',{end:'cal'})+'</div></div>';
  }
  function trip(st){
    var h=tripBand(st),body;
    if(st==='loading') body='<div class="trip full"><section class="panel pick">'+sk('50%')+'<div style="height:12px"></div>'+sk('80%',56)+'<div style="height:12px"></div>'+sk('60%')+'</section><section class="panel verdict" style="background:var(--surf)">'+sk('40%',28)+'<div style="height:12px"></div>'+sk('90%',24)+'<div style="height:16px"></div>'+sk('100%',8)+'</section><section class="panel chartp">'+sk('30%',22)+'<div style="height:12px"></div>'+sk('100%',220)+'</section></div>';
    else if(st==='failed') body='<div class="panel empty">'+pict('alert','stop')+'<h2>Trip not found</h2><p>It may have been deleted.</p>'+btn('Back to trips',{i:'back'})+'</div>';
    else if(st==='booked') body='<div class="stack"><section class="panel pick"><small>Everything\'s booked</small><b class="price num">$4,187</b><p style="font-weight:700;color:var(--muted)">paid in total. Nothing left to track on this trip.</p></section><section class="panel sides">'+REC_F+REC_H+'</section></div>';
    else if(st==='bought') body='<div class="stack2"><div class="stack">'+
        '<div class="pair">'+pickPanel({label:'Your pick, hotel',price:'$1,275',delta:'2.7% since the last check',up:0})+verdict('near')+'</div>'+
        '<section class="panel sides">'+REC_F+SIDE_H+'</section>'+chartPanel('hotel',{noSwitch:1,mark:20})+'</div>'+offers({side:'hotel',exp:P==='ios'})+'</div>';
    else if(st==='flightsonly') body='<div class="stack2"><div class="stack">'+
        '<div class="pair">'+pickPanel({label:'Your pick, flights',price:'$2,912',delta:'5.3% since the last check'})+verdict('low','these flights')+'</div>'+
        '<section class="panel sides">'+SIDE_F+'</section>'+chartPanel('flight',{noSwitch:1})+'</div>'+offers({side:'flight',exp:1})+'</div>';
    else if(st==='fresh') body='<div class="trip full">'+pickPanel({price:'$0',wait:1,label:'Your pick, flights and hotel'}).replace('$0','<span style="color:var(--muted)">$ —</span>')+verdict('learn').replace('Tracking this pair for 2 days.','Waiting for the first full check of this pair.')+chartPanel('total',{none:1})+offers({fetch:1})+'</div>';
    else {
      var v=st==='learning'?'learn':(st==='above'?'above':'low');
      var pk=st==='above'?pickPanel({price:'$4,599',delta:'3.1% since the last check',up:1}):pickPanel();
      body='<div class="trip full">'+pk+verdict(v)+'<section class="panel sides two">'+SIDE_F+SIDE_H+'</section>'+
        chartPanel(st==='flightview'?'flight':'total',{above:st==='above'})+offers({tab:st==='hotels'?'hotels':'flights',exp:st!=='collapsed'})+'</div>';
      if(st==='above') body=body.split('$2,912').join('$3,324');
    }
    h+='<main class="page">'+body+'</main>';
    if(st==='markbought') h+=(P==='ios'?sheet('Mark flights as bought',markForm('flight')+'<div class="formacts">'+btn('Cancel')+btn('Mark bought',{c:'pri',i:'check'})+'</div>'):dialog('Mark flights as bought',markForm('flight'),btn('Cancel')+btn('Mark bought',{c:'pri',i:'check'})));
    if(st==='markerror') h+=dialog('Mark hotel as booked','<div class="fg">'+fld('Hotel','',{ph:1,err:'Name what you bought (up to 200 characters)'})+'<div class="fg" style="grid-template-columns:1fr 1fr">'+fld('Paid','0',{pre:'<b>$</b>',err:'Enter what you paid, up to $100,000'})+fld('Date','Dec 11, 2026',{end:'cal'})+'</div></div>',btn('Cancel')+btn('Mark booked',{c:'pri',i:'check'}));
    if(st==='delete') h+=dialog('Delete this trip?','<p>This will permanently delete "Hawaii Longer" and all price history.</p>',btn('Cancel')+btn('Delete',{c:'pri danger',i:'trash'}));
    if(st==='bought') h+=toast('Flights marked as bought.','They\'re no longer tracked.');
    if(st==='collapsed') h+=toast('Removed from tracking.','Restore it from trip settings.');
    return h;
  }

  /* ================= forms ================= */
  var AIRPORTS='<div class="sugg" role="listbox"><button class="cur">'+pict('plane','sm')+'<span><b>SFO</b> San Francisco International</span><small>San Francisco, United States</small></button>'+
    '<button>'+pict('plane','sm mute')+'<span><b>SFB</b> Orlando Sanford International</span><small>Orlando, United States</small></button>'+
    '<button>'+pict('pin','sm mute')+'<span><b>SFJ</b> Kangerlussuaq</span><small>Kangerlussuaq, Greenland</small></button></div>';
  function sect(title,badge,open,body){
    return '<section class="panel"><button class="sech" aria-expanded="'+(open?'true':'false')+'"><h2>'+title+'</h2>'+badge+ic(open?'chevup':'chev')+'</button>'+(open?'<div class="secb">'+body+'</div>':'')+'</section>';
  }
  function formDetails(st){
    var bad=st==='invalid',air=st==='airports',blank=st==='default'||bad||air;
    return '<section class="panel"><div class="ph2"><h2>Trip details</h2></div><div class="fg">'+
      fld('Trip name',blank&&!air?'e.g., Summer Hawaii Vacation':'Hawaii Longer',{ph:blank&&!air,err:bad?'Trip name is required':''})+
      '<div class="fg c2">'+fld('From (airport)',air?'SF':(blank?'Search airports...':'SFO, San Francisco International'),{ph:blank&&!air,pre:ic('plane'),pop:air?AIRPORTS:'',err:bad?'Enter a valid 3-letter airport code':''})+
        fld('To (airport)',blank?'Search airports...':'KOA, Ellison Onizuka Kona International',{ph:blank,pre:ic('pin')})+'</div>'+
      '<div class="fg c2">'+fld('Departure date',blank?'Dec 12, 2026':'Dec 20, 2026',{end:'cal'})+fld('Return date',bad?'Dec 10, 2026':(blank?'Dec 19, 2026':'Dec 26, 2026'),{end:'cal',err:bad?'Return date must be after departure':''})+'</div>'+
      '<div class="fg c2">'+sel('Number of travelers',blank?'1 adult':'2 adults')+'<div class="fld"><span class="l">Trip type</span>'+sw('Round trip',true)+'</div></div></div></section>';
  }
  function flightPrefs(o){o=o||{};
    var bought=o.bought;
    var body=(bought?'<div class="rec" style="padding:0">'+pict('check','go')+'<p>Flights bought Dec 10, $2,912<small>UA1457 + UA1718 / UA1719 + UA2831</small></p>'+btn('Undo',{i:'undo'})+'</div>':cb('Track flight prices',true))+
      '<div class="'+(bought?'off':'')+'" style="display:grid;gap:16px"><div class="fld"><span class="l">Cabin class</span><div class="chips"><button class="pill" aria-pressed="true">Economy</button><button class="pill" aria-pressed="false">Premium Economy</button><button class="pill" aria-pressed="false">Business</button><button class="pill" aria-pressed="false">First Class</button></div></div>'+
      '<div class="fg c2">'+sel('Stops','Any number of stops')+fld('Preferred airlines',o.filled?itag('UA')+itag('AS'):'Type airline codes (e.g., UA, AA, DL)',{ph:!o.filled,hint:'Enter 2-letter airline codes, press Enter to add'})+'</div></div>';
    return sect('Flight preferences',bought?chip('done','Flights bought','check'):chip('near','Tracked'),o.open,body);
  }
  function hotelPrefs(o){o=o||{};
    var body=cb('Track hotel prices',true)+
      fld('City',o.filled?'Kailua-Kona':'e.g., Downtown Orlando, Waikiki',{ph:!o.filled,err:o.err?'City is required when tracking hotel prices':'',hint:'Used instead of the destination airport when searching for hotels.'})+
      '<div class="fg c3">'+sel('Rooms','1')+sel('Adults per room','2')+sel('Room selection','Cheapest available')+'</div>'+
      '<div class="fg c2">'+fld('Preferred room types',o.filled?itag('King')+itag('Suite'):'e.g., King, Suite, Studio',{ph:!o.filled})+fld('Preferred views',o.filled?itag('Ocean'):'e.g., Ocean, City, Garden',{ph:!o.filled})+'</div>'+
      sel('Minimum star rating',o.filled?'3 stars or higher':'Any rating',{hint:'Hotels below this star rating are excluded from tracking.'});
    return sect('Hotel preferences',chip('near','Tracked'),o.open,body);
  }
  function alerts(o){o=o||{};
    return '<section class="panel"><div class="ph2"><h2>Price alerts</h2></div><div class="fg"><div class="fg c2">'+sel('Alert me when',o.hotelOnly?'Hotel price only':'Total trip price')+fld('Drops below',o.filled?(o.hotelOnly?'1,088':'4,000'):'2000',{ph:!o.filled,pre:'<b>$</b>'})+'</div>'+
      (o.note?'<p class="note" style="margin:0;font-size:13.5px;color:var(--ink);font-weight:600">'+ic('bell')+' '+o.note+'</p>':'')+
      '<div>'+sw('Email notifications',!!o.filled)+'<span class="h" style="display:block;color:var(--muted);font-size:13px">Get notified via email when prices drop</span></div></div></section>';
  }
  function formWeb(mode,st){
    var edit=mode==='edit';
    var h=band('<div class="tt"><div><div class="backrow">'+btn('Back',{c:'quiet',i:'back'})+'</div><h1>'+(edit?'Edit trip':'New trip')+'</h1><p style="font-weight:700;margin-top:4px">'+(edit?'Update settings for "Hawaii Longer"':'Set up price tracking for your vacation')+'</p></div></div>');
    if(st==='loading') return h+'<main class="page"><div class="narrow"><div class="panel empty">'+ic('refresh','spin')+'<p>Loading trip...</p></div></div></main>';
    if(st==='failed') return h+'<main class="page"><div class="narrow"><div class="panel empty">'+pict('alert','stop')+'<h2>Trip not found</h2><p>Failed to load trip. Please try again.</p>'+btn('Back to trips',{i:'back'})+'</div></div></main>';
    var open=st==='open'||st==='invalid'||edit;
    h+='<main class="page"><div class="narrow">'+formDetails(edit?'filled':st)+
      (edit?flightPrefs({open:1,filled:1,bought:1}):flightPrefs({open:open,filled:0}))+
      hotelPrefs({open:open,filled:edit,err:st==='invalid'})+
      alerts(edit?{filled:1,hotelOnly:1,note:'Your alert now watches the hotel only, at $1,088: your $4,000 budget minus the $2,912 you paid for flights.'}:{});
    if(edit) h+='<section class="panel"><div class="ph2"><h2>Removed from tracking</h2></div>'+(st==='noremoved'?'<p style="color:var(--muted)">Nothing removed. Remove a flight or hotel from its row on the trip page.</p>':
      '<small style="font-weight:800;margin-bottom:4px">Flights</small><div class="rm"><span>Spirit, NK412 + NK1187 / NK733 + NK2050</span>'+btn('Restore',{i:'undo'})+'</div>'+
      '<small style="font-weight:800;margin:12px 0 4px">Hotels</small><div class="rm"><span>Kona Seaside Hotel</span>'+btn('Restore',{i:'undo'})+'</div><div class="rm"><span>Holiday Inn Express &amp; Suites Kailua-Kona</span>'+btn('Restore',{i:'undo'})+'</div>')+'</section>';
    h+='<div class="formacts">'+btn('Cancel')+btn(edit?'Save changes':'Create trip',{c:'pri',dis:!edit&&(st==='default'||st==='invalid'||st==='airports'||st==='open')})+'</div></div></main>';
    if(st==='invalid') h+=toast('Please fix the errors before submitting','4 fields need attention');
    return h;
  }
  var CAL=(function(){
    var s='<div class="cal">'+['S','M','T','W','T','F','S'].map(function(d){return '<span>'+d+'</span>';}).join('')+'<i></i><i></i>';
    for(var d=1;d<=31;d++) s+='<button'+(d<11?' disabled':'')+' class="'+(d===20||d===26?'sel':(d>20&&d<26?'rng':''))+'">'+d+'</button>';
    return s+'</div>';
  })();
  function formIos(mode,st){
    var edit=mode==='edit',bad=st==='invalid',air=st==='airports';
    var h=band('<div class="tt"><h1>'+(edit?'Edit trip':'New trip')+'</h1></div>',{back:'Close'});
    h+='<main class="page"><div class="narrow"><section class="panel"><div class="fg">'+
      '<div class="seg block" role="radiogroup" aria-label="Trip type"><button role="radio" aria-checked="true">Round trip</button><button role="radio" aria-checked="false">One way</button></div>'+
      fld('From',air?'SF':(bad?'Search airports':'SFO, San Francisco'),{ph:bad,pre:ic('plane'),pop:air?AIRPORTS:'',err:bad?'Choose an origin airport from the list.':''})+
      '<div>'+btn('Swap',{i:'swap'})+'</div>'+
      fld('To',bad||air?'Search airports':'KOA, Kailua-Kona',{ph:bad||air,pre:ic('pin'),err:bad?'Choose a destination airport from the list.':''})+
      '<div class="fg" style="grid-template-columns:1fr 1fr">'+fld('Depart','Dec 20',{end:'cal'})+fld('Return',bad?'Dec 18':'Dec 26',{end:'cal',err:bad?'Return must be after departure':''})+'</div>'+
      sel('Adults','2 Adults')+
      fld('Trip name',bad?'Name this trip':'Hawaii Longer',{ph:bad,err:bad?'Trip name is required.':'',hint:edit?'':'Filled in from the destination. Change it any time.'})+'</div></section>'+
      '<section class="panel"><div class="ph2"><h2>Flights</h2>'+(edit?chip('done','Flights bought','check'):chip('near','Tracked'))+'</div><div class="fg">'+
        (edit?'<div class="rec" style="padding:0">'+pict('check','go')+'<p>Flights bought Dec 10, $2,912<small>UA1457 + UA1718 / UA1719 + UA2831</small></p>'+btn('Undo',{i:'undo'})+'</div>':sw('Track flight prices',true))+
        '<div class="fld'+(edit?' off':'')+'"><span class="l">Cabin</span><div class="chips"><button class="pill" aria-pressed="true">Economy</button><button class="pill" aria-pressed="false">Premium</button><button class="pill" aria-pressed="false">Business</button><button class="pill" aria-pressed="false">First</button></div></div>'+
        '<div class="'+(edit?'off':'')+'">'+sw('Non-stop only',false)+'</div></div></section>'+
      '<section class="panel"><div class="ph2"><h2>Hotel</h2>'+chip('near','Tracked')+'</div><div class="fg">'+sw('Hotel tracking',true)+fld('Hotel city','Kailua-Kona',{hint:edit?'':'Filled in from the destination.'})+'</div></section>'+
      '<section class="panel"><div class="ph2"><h2>Price alert</h2></div>'+fld('Total drops below',edit?'1,088':'4,000',{pre:'<b>$</b>',hint:edit?'Now watches the hotel only: your $4,000 budget minus the $2,912 you paid for flights.':''})+'</section>';
    if(edit) h+='<section class="panel"><div class="ph2"><h2>Removed from tracking</h2></div><div class="rm"><span>Spirit, NK412 + NK1187 / NK733 + NK2050</span>'+btn('Restore',{i:'undo'})+'</div><div class="rm"><span>Kona Seaside Hotel</span>'+btn('Restore',{i:'undo'})+'</div></section>';
    h+='<div class="formacts">'+btn('Cancel')+btn(edit?'Save changes':'Create trip',{c:'pri',dis:bad||air})+'</div></div></main>';
    if(st==='dates') h+=sheet('Departure and return','<div class="ph2"><b style="font-weight:800">December 2026</b><div class="rg" style="flex-wrap:nowrap;gap:0">'+btn('Nov',{c:'quiet',i:'back'})+btn('Jan',{c:'quiet',end:'fwd'})+'</div></div>'+CAL+'<div class="formacts">'+btn('Done',{c:'pri'})+'</div>');
    if(st==='discard') h+=dialog('Discard this trip?','<p>Your entries will be lost.</p>',btn('Keep editing')+btn('Discard',{c:'pri danger'}));
    return h;
  }

  /* ================= settings, sign in, errors ================= */
  function settings(st){
    var admin=st==='admin';
    var h=band('<div class="tt"><div>'+(P==='web'?'<div class="backrow">'+btn('Back',{c:'quiet',i:'back'})+'</div>':'')+'<h1>Settings</h1></div></div>',{back:'Trips'});
    h+='<main class="page"><div class="narrow"><section class="panel"><div class="ph2"><h2>'+pict('mail','sm')+'Notifications</h2></div><p style="color:var(--muted);margin:-6px 0 10px">Manage how you hear about price changes on your tracked trips.</p>'+
      sw('Email notifications',true)+'<p style="color:var(--muted);font-size:13px">Get a daily digest when a tracked trip drops below your price target.</p></section>';
    if(admin) h+='<section class="panel"><div class="ph2"><h2>'+pict('shield','sm')+'Admin</h2></div><p style="color:var(--muted);margin:-6px 0 14px">Operator feature flags. These change behavior for every user, instantly.</p>'+
      '<div class="fg"><div class="fld"><span class="l">Flight provider</span><div class="seg" role="radiogroup"><button role="radio" aria-checked="false">Skiplagged</button><button role="radio" aria-checked="true">Kiwi</button><button role="radio" aria-checked="false">Fast Flights</button></div><span class="h">Which source the daily check uses for flight prices.</span></div>'+
      '<div>'+sw('Route insights',true)+'<p style="color:var(--muted);font-size:13px">Store Google route fares with each check.</p></div><div>'+sw('AI home summary',true)+'<p style="color:var(--muted);font-size:13px">Write the Insights summary with Groq.</p></div></div></section>';
    if(st==='dev') h+='<section class="panel"><div class="ph2"><h2>'+pict('wrench','sm')+'Developer</h2>'+chip('learn','Dev builds only')+'</div>'+'<p style="color:var(--muted);margin:-6px 0 12px">Fire a local price-drop notification to check how it renders.</p>'+btn('Preview price-drop',{i:'bell'})+'</section>';
    h+='</div></main>';
    if(st==='saved') h+=toast('Email notifications enabled','You\'ll receive price-drop alerts via email.');
    return h;
  }
  var GLOGO='<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.500"/><path d="M12 12h8" stroke="currentColor" stroke-width="2.500" stroke-linecap="round"/></svg>';
  function signin(st){
    var busy=st==='busy',bad=st==='failed';
    return '<main class="signin"><div><div class="brand" style="margin-bottom:28px"><span class="pict">'+ic('plane')+'</span>Price Tracker</div>'+
      '<h1>Know when your trip gets cheaper.</h1><p class="lede">Track the flights and hotel for a trip together, see how today\'s price compares with its own history, and get an email when it drops.</p>'+
      '<div class="feat"><span>'+pict('plane','sm')+'Flights</span><span>'+pict('bed','sm')+'Hotels</span><span>'+pict('bell','sm')+'Price alerts</span></div></div>'+
      '<div class="gcard"><h2>Ready to get started?</h2><p>Sign in to create your first trip and start tracking prices.</p>'+
      (bad?'<div class="alert" role="alert">'+ic('alert')+'<span>Access denied. Contact the admin to be added to the allowlist.</span></div>':'')+
      '<button class="btn block"'+(busy?' disabled':'')+'>'+(busy?ic('refresh','spin')+'Signing in...':GLOGO+(P==='ios'?'Continue with Google':'Sign in with Google'))+'</button>'+
      '<small>'+(P==='ios'?'We never store passwords.':'Google sign-in only. We never store passwords.')+'</small></div></main>';
  }
  function denied(){return '<main class="center"><div class="panel">'+pict('shield','stop')+'<h1>Access denied</h1><p>This Google account isn\'t on the allowlist. If you think it should be, reach out to the owner.</p>'+btn('Back to sign in',{i:'back'})+'</div></main>';}
  function errorPage(st){
    if(st==='expired') return band('')+'<main class="center" style="min-height:70vh"><div class="panel">'+pict('clock','mute')+'<h1>Session expired</h1><p>Your session has expired. Please sign in again to continue. Redirecting to home page...</p>'+btn('Sign in',{c:'pri'})+'</div></main>';
    return band('')+'<main class="center" style="min-height:70vh"><div class="panel">'+pict('alert','stop')+'<h1>Something went wrong</h1><p>We couldn\'t load your trips. This might be a temporary issue.</p><div class="rg" style="justify-content:center">'+btn('Try again',{c:'pri',i:'refresh'})+btn('Go home')+'</div>'+
      '<details class="dev"><summary>Error details (development only)</summary>TypeError: Failed to fetch</details></div></main>';
  }
  function kit(){
    return band('<div class="tt"><h1>Components</h1><div class="rg">'+btn('Secondary',{i:'refresh'})+btn('Primary',{c:'pri',i:'plus'})+'</div></div>')+
    '<main class="page"><div class="kit narrow">'+
      '<section class="panel"><h3>Buttons, 44 high, always labelled</h3><div class="rowx">'+btn('Primary',{c:'pri',i:'plus'})+btn('Secondary',{i:'refresh'})+btn('Quiet',{c:'quiet',i:'back'})+btn('Delete',{c:'danger',i:'trash'})+btn('Delete',{c:'pri danger',i:'trash'})+btn('Disabled',{dis:1})+btn('Refreshing',{i:'refresh',spin:1,dis:1})+'</div></section>'+
      '<section class="panel"><h3>Verdict chips</h3><div class="rowx">'+chip('low','Lowest in 21 days','down')+chip('near','Near its low')+chip('above','Above usual','up')+chip('learn','Still learning','clock')+'</div>'+
        '<h3 style="margin-top:14px">Status chips</h3><div class="rowx">'+chip('learn','Paused','pause')+chip('learn','Expired')+chip('err','Error','alert')+chip('warn','Stale','clock')+chip('done','Flights bought','check')+chip('done','Hotel booked','check')+'<span class="tag">Your pick</span></div></section>'+
      '<section class="panel"><h3>Pictograms</h3><div class="rowx">'+pict('plane')+pict('bed')+pict('check','go')+pict('up','hold')+pict('alert','stop')+pict('clock','mute')+pict('chat','sm')+'</div></section>'+
      '<section class="panel"><h3>Selection</h3><div class="rowx"><div class="seg"><button aria-pressed="true">Total</button><button aria-pressed="false">Flight</button><button aria-pressed="false">Hotel</button></div>'+
        '<div class="tabs"><button aria-selected="true">'+ic('plane')+'Flights</button><button aria-selected="false">'+ic('bed')+'Hotels</button></div>'+sw('Tracking on',true)+sw('Tracking paused',false)+cb('Track flight prices',true)+cb('Track hotel prices',false)+'</div></section>'+
      '<section class="panel"><h3>Fields</h3><div class="fg c2">'+fld('Trip name','Hawaii Longer')+fld('From (airport)','Search airports...',{ph:1,pre:ic('plane')})+fld('Return date','Dec 10, 2026',{end:'cal',err:'Return date must be after departure'})+sel('Stops','Any number of stops',{hint:'Hint text sits under the field.'})+'</div></section>'+
      '<div class="pair">'+verdict('low')+verdict('near')+verdict('above')+verdict('learn')+'</div>'+
      '<section>'+tripRow(TRIPS[0])+tripRow(TRIPS[4])+'</section>'+
    '</div></main>';
  }

  /* ================= router ================= */
  var WEB={
    signin:function(){return signin('idle');},denied:denied,error:errorPage,
    trips:function(st){return tripsWeb(st);},
    chat:function(st){return tripsWeb('data',st);},
    trip:trip,
    'new':function(st){return formWeb('new',st);},edit:function(st){return formWeb('edit',st);},
    settings:settings,kit:kit
  };
  var IOS={
    signin:signin,trips:tripsIos,chat:chatIos,trip:trip,
    'new':function(st){return formIos('new',st);},edit:function(st){return formIos('edit',st);},
    settings:settings,kit:kit
  };
  var ROUTE=null;
  function report(){try{parent.postMessage({vptMock:1,route:ROUTE,height:document.documentElement.scrollHeight},'*');}catch(e){}}
  function render(){
    var p=(ROUTE||(location.hash||'#web-trips-data-light').slice(1)).split('-');
    P=p[0]==='ios'?'ios':'web';
    var screen=p[1]||'trips',st=p[2]||'data',theme=p[3]||'light';
    document.documentElement.classList.toggle('dark',theme==='dark');
    document.body.className=P+(screen==='signin'?' signinb':'');
    var fn=(P==='ios'?IOS:WEB)[screen]||WEB.trips;
    document.body.innerHTML=fn(st);
    window.scrollTo(0,0);
    requestAnimationFrame(report);
  }
  window.addEventListener('hashchange',function(){ROUTE=null;render();});
  window.addEventListener('message',function(e){var d=e.data;if(d&&d.vptRoute){ROUTE=d.vptRoute;render();}else if(d&&d.vptMeasure){report();}});
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(report);
  try{parent.postMessage({vptMock:1,ready:1},'*');}catch(e){}
  var rt,lastC=chartClass();window.addEventListener('resize',function(){clearTimeout(rt);rt=setTimeout(function(){var c=chartClass();if(c!==lastC){lastC=c;render();}},60);});
  document.addEventListener('click',function(e){if(e.target.closest('a,button')) e.preventDefault();});
  render();
})();
